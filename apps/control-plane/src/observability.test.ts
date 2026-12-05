import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { Pool } from 'pg';
import { FileSystemObjectStore } from '@aidevos-open/evidence';
import { buildControlPlaneApp } from './app.js';
import {
  ControlPlaneMetrics,
  PersistentRunLogStore,
  TokenBudgetTracker,
  resolveTraceContext,
} from './observability.js';

describe('observability', () => {
  it('persists bounded run logs and recovers them from cold ObjectStore-backed instances', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-run-logs-'));
    const objectRoot = path.join(tmpDir, 'objects');
    try {
      const firstStore = new PersistentRunLogStore(new FileSystemObjectStore(objectRoot));
      await firstStore.append(
        'org-1',
        'run-1',
        Array.from({ length: 205 }, (_, index) => ({
          chunk: String(index),
          sequence: index,
        })),
      );
      await firstStore.append(
        'org-1',
        'run-large',
        Array.from({ length: 10 }, (_, index) => ({
          chunk: 'x'.repeat(4_000),
          sequence: index,
        })),
      );

      const chunkDir = path.join(objectRoot, 'logs', 'org-1', 'run-1', 'chunks');
      expect(fs.readdirSync(chunkDir).filter((name) => name.endsWith('.json'))).toHaveLength(1);

      const coldStore = new PersistentRunLogStore(new FileSystemObjectStore(objectRoot));
      const recovered = await coldStore.getEntries('org-1', 'run-1');
      expect(recovered).toHaveLength(200);
      expect(recovered[0]).toMatchObject({ chunk: '5', sequence: 5 });
      expect(recovered.at(-1)).toMatchObject({ chunk: '204', sequence: 204 });

      const boundedLarge = await coldStore.getEntries('org-1', 'run-large');
      expect(boundedLarge.length).toBeGreaterThan(0);
      expect(
        boundedLarge.reduce(
          (total, entry) => total + Buffer.byteLength(JSON.stringify(entry), 'utf8'),
          0,
        ),
      ).toBeLessThanOrEqual(64 * 1024);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('merges append chunks from independent replicas sharing an object store', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-run-logs-replicas-'));
    try {
      const root = path.join(tmpDir, 'objects');
      const replicaA = new PersistentRunLogStore(new FileSystemObjectStore(root));
      const replicaB = new PersistentRunLogStore(new FileSystemObjectStore(root));
      await Promise.all([
        replicaA.append('org-1', 'run-1', { replica: 'a', sequence: 1 }),
        replicaB.append('org-1', 'run-1', { replica: 'b', sequence: 2 }),
      ]);
      const entries = await new PersistentRunLogStore(new FileSystemObjectStore(root)).getEntries('org-1', 'run-1');
      expect(entries).toEqual(expect.arrayContaining([{ replica: 'a', sequence: 1 }, { replica: 'b', sequence: 2 }]));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('writes one chunk per append without scanning or rewriting persisted logs', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-run-logs-appends-'));
    try {
      const objectStore = new FileSystemObjectStore(path.join(tmpDir, 'objects'));
      const putJson = vi.spyOn(objectStore, 'putJson');
      const getJson = vi.spyOn(objectStore, 'getJson');
      const runLogs = new PersistentRunLogStore(objectStore);
      for (let sequence = 0; sequence < 250; sequence += 1) {
        await runLogs.append('org-1', 'run-1', { sequence });
      }

      expect(putJson).toHaveBeenCalledTimes(250);
      expect(putJson.mock.calls.every(([key]) => key.startsWith('logs/org-1/run-1/chunks/'))).toBe(true);
      expect(getJson).not.toHaveBeenCalled();
      const replica = new PersistentRunLogStore(new FileSystemObjectStore(path.join(tmpDir, 'objects')));
      const recovered = await replica.getEntries('org-1', 'run-1');
      expect(recovered).toHaveLength(200);
      expect(recovered[0]).toEqual({ sequence: 50 });
      expect(recovered.at(-1)).toEqual({ sequence: 249 });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('propagates valid W3C trace IDs and generates valid replacements for invalid headers', async () => {
    const traceId = 'a'.repeat(32);
    const spanId = 'b'.repeat(16);
    const incoming = `00-${traceId}-${spanId}-01`;
    const propagated = resolveTraceContext(incoming);
    expect(propagated).toEqual({ traceparent: incoming, traceId, spanId });

    const generated = resolveTraceContext('invalid-traceparent');
    expect(generated.traceparent).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/);
    expect(generated.traceId).not.toBe('0'.repeat(32));
    expect(generated.spanId).not.toBe('0'.repeat(16));

    const app = buildControlPlaneApp({ authMode: 'dev' });
    try {
      const propagatedResponse = await app.inject({
        method: 'GET',
        url: '/healthz',
        headers: { traceparent: incoming },
      });
      expect(propagatedResponse.headers.traceparent).toBe(incoming);

      const generatedResponse = await app.inject({
        method: 'GET',
        url: '/healthz',
        headers: { traceparent: 'not-a-traceparent' },
      });
      expect(generatedResponse.headers.traceparent).toMatch(
        /^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/,
      );
    } finally {
      await app.close();
    }
  });

  it('formats preserved legacy counters and labeled HTTP/token metrics', async () => {
    const metrics = new ControlPlaneMetrics();
    metrics.incrementRunsDispatched(2);
    metrics.incrementPrsPublished();
    metrics.incrementWebhooksReceived();
    metrics.incrementWorkerClaims();
    metrics.incrementLeaseReaps();
    metrics.recordHttpRequest('GET', 200, 12.5);
    metrics.recordHttpRequest('post', 503, 8.25);
    metrics.recordTokenUsage('org-1', 75);
    metrics.incrementTokenBudgetRejections();

    const formatted = metrics.formatPrometheus();
    expect(formatted).toContain('aidevos_runs_dispatched_total 2');
    expect(formatted).toContain('aidevos_prs_published_total 1');
    expect(formatted).toContain('aidevos_webhooks_received_total 1');
    expect(formatted).toContain('aidevos_worker_claims_total 1');
    expect(formatted).toContain('aidevos_lease_reaps_total 1');
    expect(formatted).toContain('aidevos_http_requests_total{method="GET",status_class="2xx"} 1');
    expect(formatted).toContain('aidevos_http_requests_total{method="POST",status_class="5xx"} 1');
    expect(formatted).toContain(
      'aidevos_http_request_duration_ms_sum{method="GET",status_class="2xx"} 12.5',
    );
    expect(formatted).toContain(
      'aidevos_http_request_duration_ms_count{method="GET",status_class="2xx"} 1',
    );
    expect(formatted).toContain('aidevos_tokens_consumed_total{org_id="org-1"} 75');
    expect(formatted).toContain('aidevos_token_budget_rejections_total 1');

    const app = buildControlPlaneApp({ authMode: 'dev' });
    try {
      await app.inject({ method: 'GET', url: '/healthz' });
      const response = await app.inject({ method: 'GET', url: '/metrics' });
      expect(response.statusCode).toBe(200);
      expect(response.body).toContain(
        'aidevos_http_requests_total{method="GET",status_class="2xx"}',
      );
      expect(response.body).toContain('aidevos_tokens_consumed_total');
      expect(response.body).toContain('aidevos_token_budget_rejections_total');
    } finally {
      await app.close();
    }
  });

  it('tracks UTC-daily capacity usage and rejects run and batch dispatch at the configured limit', async () => {
    const now = new Date('2026-12-05T12:00:00.000Z');
    const tracker = new TokenBudgetTracker(() => now);
    tracker.recordUsage('org-1', 60);
    expect(tracker.getDailyUsage('org-1')).toBe(60);
    expect(tracker.checkBudget('org-1', 61)).toBe(true);
    expect(tracker.checkBudget('org-1', 60)).toBe(false);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-token-budget-'));
    const objectStoreRoot = path.join(tmpDir, 'objects');
    const changeDir = path.join(tmpDir, 'openspec', 'changes', '074-observability');
    fs.mkdirSync(changeDir, { recursive: true });
    fs.writeFileSync(
      path.join(changeDir, 'proposal.md'),
      [
        '# Proposal: Observability',
        '',
        '## Target Paths',
        '- `src/example.ts`',
        '',
        '## Acceptance Criteria',
        '- Passes tests',
        '',
        '## Verification Commands',
        '- `pnpm test`',
        '',
      ].join('\n'),
    );

    const app = buildControlPlaneApp({
      authMode: 'dev',
      objectStoreRoot,
    });
    try {
      const project = (
        await app.inject({
          method: 'POST',
          url: '/api/v1/projects',
          payload: {
            forgeKind: 'github',
            forgeInstance: 'github.com',
            forgeRepoId: 'acme/observability',
            localRepoPath: tmpDir,
          },
        })
      ).json();
      const sync = (
        await app.inject({
          method: 'POST',
          url: `/api/v1/projects/${project.id}/sync-specs`,
          payload: { sourceSha: 'a'.repeat(40) },
        })
      ).json();
      const specId = sync.created[0].id as string;

      const policyResponse = await app.inject({
        method: 'PUT',
        url: '/api/v1/capacity/policy',
        payload: {
          maxConcurrentRuns: 5,
          maxConcurrentTasks: 10,
          maxReworkLoops: 2,
          sandboxTimeoutSec: 900,
          dailyTokenBudget: 100,
        },
      });
      expect(policyResponse.statusCode).toBe(200);

      const firstRunResponse = await app.inject({
        method: 'POST',
        url: '/api/v1/runs',
        payload: {
          projectId: project.id,
          specId,
          templateSlug: 'standard-feature',
          requestKey: 'budget-first-run',
        },
      });
      expect(firstRunResponse.statusCode).toBe(201);
      const runId = firstRunResponse.json().run.id as string;

      const claimResponse = await app.inject({
        method: 'POST',
        url: '/api/v1/worker/claim',
        payload: { workerId: 'budget-worker' },
      });
      expect(claimResponse.statusCode).toBe(200);
      const claim = claimResponse.json().claimed;

      const incomingTraceparent = `00-${'c'.repeat(32)}-${'d'.repeat(16)}-01`;
      const logResponse = await app.inject({
        method: 'POST',
        url: '/api/v1/worker/logs',
        headers: { traceparent: incomingTraceparent },
        payload: {
          orgId: claim.run.orgId,
          runId,
          taskId: claim.task.id,
          generation: 1,
          leaseEpoch: claim.task.leaseEpoch,
          leaseOwner: claim.task.leaseOwner,
          stage: 'agent_started',
          chunk: 'Starting budgeted run',
        },
      });
      expect(logResponse.statusCode).toBe(200);

      const completeResponse = await app.inject({
        method: 'POST',
        url: '/api/v1/worker/complete',
        payload: {
          orgId: claim.run.orgId,
          runId,
          taskId: claim.task.id,
          generation: 1,
          leaseEpoch: claim.task.leaseEpoch,
          leaseOwner: claim.task.leaseOwner,
          status: 'succeeded',
          headSha: 'a'.repeat(40),
          diffSha: 'b'.repeat(64),
          unifiedDiff: 'diff --git a/src/example.ts b/src/example.ts\n+1\n',
          tokenUsage: {
            promptTokens: 40,
            completionTokens: 60,
          },
        },
      });
      expect(completeResponse.statusCode).toBe(200);

      const logsResponse = await app.inject({
        method: 'GET',
        url: `/api/v1/runs/${runId}/logs`,
      });
      expect(logsResponse.json().entries[0]).toMatchObject({
        traceId: 'c'.repeat(32),
      });

      const capacityResponse = await app.inject({
        method: 'GET',
        url: '/api/v1/capacity',
      });
      expect(capacityResponse.json()).toMatchObject({
        dailyTokensUsed: 100,
        quotaPolicies: [expect.objectContaining({ dailyTokenBudget: 100 })],
      });

      const rejectedRun = await app.inject({
        method: 'POST',
        url: '/api/v1/runs',
        payload: {
          projectId: project.id,
          specId,
          templateSlug: 'standard-feature',
          requestKey: 'budget-second-run',
        },
      });
      expect(rejectedRun.statusCode).toBe(429);
      expect(rejectedRun.json()).toMatchObject({
        error: 'daily_token_budget_exceeded',
        dailyTokensUsed: 100,
        dailyTokenBudget: 100,
      });

      const rejectedBatch = await app.inject({
        method: 'POST',
        url: '/api/v1/batches',
        payload: {
          projectId: project.id,
          specIds: [specId],
          templateSlug: 'standard-feature',
        },
      });
      expect(rejectedBatch.statusCode).toBe(429);
      expect(rejectedBatch.json().error).toBe('daily_token_budget_exceeded');
    } finally {
      await app.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('uses the durable daily_token_usage tokens_used column', async () => {
    const queries: string[] = [];
    const client = {
      async query(sql: string) {
        queries.push(sql);
        if (sql.startsWith('SELECT tokens_used')) {
          return { rows: [{ tokens_used: '42' }] };
        }
        return { rows: [] };
      },
      release() {},
    };
    const pool = {
      async connect() {
        return client;
      },
    } as unknown as Pool;
    const tracker = new TokenBudgetTracker({
      now: () => new Date('2026-12-05T12:00:00.000Z'),
      pgPool: pool,
    });

    await tracker.recordUsageDurable('org-1', 5);
    await expect(tracker.getDailyUsageDurable('org-1')).resolves.toBe(42);

    expect(queries).toContainEqual(expect.stringContaining(
      'INSERT INTO daily_token_usage (org_id, usage_day, tokens_used, updated_at)',
    ));
    expect(queries).toContainEqual(expect.stringContaining(
      'tokens_used = daily_token_usage.tokens_used + EXCLUDED.tokens_used',
    ));
    expect(queries).toContainEqual(expect.stringContaining(
      'SELECT tokens_used FROM daily_token_usage',
    ));
    expect(queries.join(' ')).not.toContain('SELECT tokens FROM daily_token_usage');
  });
});
