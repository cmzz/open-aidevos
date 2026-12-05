import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { buildControlPlaneApp } from './app.js';
import { DagSchedulerEngine } from '@aidevos-open/orchestration';
import { GitHubForgeAdapter } from '@aidevos-open/forge';
import { createAccountRepository, generateSessionToken, hashSessionToken, serializeSessionCookie } from './auth/accounts.js';


it('returns account details for an authenticated local session', async () => {
  const accountRepository = createAccountRepository();
  const member = await accountRepository.createMember({
    orgId: '00000000-0000-0000-0000-000000000001',
    email: 'auth-me@example.test',
    displayName: 'Auth Me',
    role: 'maintainer',
    passwordHash: null,
  });
  const sessionToken = generateSessionToken();
  await accountRepository.createSession({
    userId: member.user.id,
    activeOrgId: member.membership.orgId,
    tokenHash: hashSessionToken(sessionToken),
    expiresAt: new Date(Date.now() + 300_000).toISOString(),
  });
  const app = buildControlPlaneApp({ authMode: 'oidc', accountRepository });
  try {
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { cookie: serializeSessionCookie(sessionToken) },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      authMethod: 'session',
      user: { email: 'auth-me@example.test' },
      membership: { role: 'maintainer' },
    });
  } finally {
    await app.close();
  }
});

describe('live worker logs', () => {
  it('authenticates ingestion, bounds history, and isolates organizations', async () => {
    const scheduler = new DagSchedulerEngine();
    const template = scheduler.registerTemplate('log-org', {
      slug: 'logs', version: 1, name: 'Logs',
      nodes: [
        { key: 'implement', kind: 'agent', backend: 'codex' },
        { key: 'verify', kind: 'script', commands: ['pnpm test'] },
      ],
      edges: [{ from: 'implement', to: 'verify', kind: 'success', maxLoops: 0 }],
    });
    const { run } = scheduler.createRun({
      orgId: 'log-org', projectId: 'project', specId: 'spec',
      specChangeKey: '021-logs', specBundleSha: 'a'.repeat(64),
      templateId: template.id, requestKey: 'logs', targetRef: 'refs/heads/main',
      baseSha: '1'.repeat(40),
    });
    const claimed = scheduler.claimNextTask({ workerId: 'log-worker' })!;
    const app = buildControlPlaneApp({ scheduler, authMode: 'dev', workerAuthToken: 'log-token' });
    const payload = {
      orgId: run.orgId, runId: run.id, taskId: claimed.task.id,
      generation: 1, leaseEpoch: claimed.task.leaseEpoch, leaseOwner: 'log-worker',
      stage: 'agent_started', chunk: 'Starting agent',
    };
    const headers = { authorization: 'Bearer log-token' };
    try {
      for (const authorization of [undefined, 'Bearer wrong']) {
        const response = await app.inject({
          method: 'POST', url: '/api/v1/worker/logs',
          headers: authorization ? { authorization } : {}, payload,
        });
        expect(response.statusCode).toBe(401);
      }
      const address = await app.listen({ port: 0, host: '127.0.0.1' });
      const abort = new AbortController();
      const stream = await fetch(address + '/api/v1/events', {
        headers: { 'x-org-id': run.orgId }, signal: abort.signal,
      });
      const reader = stream.body!.getReader();
      try {
        await reader.read();
        expect((await app.inject({
          method: 'POST', url: '/api/v1/worker/logs', headers, payload,
        })).statusCode).toBe(200);
        const event = new TextDecoder().decode((await reader.read()).value);
        expect(event).toContain('event: task_log');
        expect(event).toContain('Starting agent');
        expect(event).not.toContain('log-token');
      } finally {
        abort.abort();
        await reader.cancel().catch(() => undefined);
      }
      for (let index = 0; index < 205; index += 1) {
        const response = await app.inject({
          method: 'POST', url: '/api/v1/worker/logs', headers,
          payload: { ...payload, chunk: String(index) },
        });
        expect(response.statusCode).toBe(200);
      }
      const history = await app.inject({
        method: 'GET', url: '/api/v1/runs/' + run.id + '/logs',
        headers: { 'x-org-id': run.orgId },
      });
      expect(history.json().entries).toHaveLength(200);
      expect(history.json().entries[0].chunk).toBe('5');
      for (let index = 0; index < 10; index += 1) {
        expect((await app.inject({
          method: 'POST', url: '/api/v1/worker/logs', headers,
          payload: { ...payload, chunk: '界'.repeat(4000) },
        })).statusCode).toBe(200);
      }
      const bounded = (await app.inject({
        method: 'GET', url: '/api/v1/runs/' + run.id + '/logs',
        headers: { 'x-org-id': run.orgId },
      })).json();
      expect(bounded.entries.length).toBeGreaterThan(0);
      expect(bounded.entries.reduce((size: number, entry: unknown) =>
        size + Buffer.byteLength(JSON.stringify(entry)), 0)).toBeLessThanOrEqual(64 * 1024);
      expect((await app.inject({
        method: 'GET', url: '/api/v1/runs/' + run.id + '/logs',
        headers: { 'x-org-id': 'another-org' },
      })).statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });
});

describe('@aidevos-open/control-plane API & repo-native OpenSpec sync', () => {
  it('fails closed when an explicit forge secret reference cannot be resolved', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-cp-secret-'));
    const secretResolver = {
      resolve: vi.fn().mockRejectedValue(new Error('vault unavailable')),
    };
    const readRef = vi
      .spyOn(GitHubForgeAdapter.prototype, 'readRef')
      .mockImplementation(async function (
        this: GitHubForgeAdapter,
        repo: Parameters<GitHubForgeAdapter['readRef']>[0],
      ) {
        const tokenResolver = (
          this as unknown as {
            tokenResolver: (repo: unknown) => Promise<string>;
          }
        ).tokenResolver;
        await tokenResolver(repo);
        return 'a'.repeat(40);
      });
    vi.stubEnv('GITHUB_TOKEN', 'global-token-must-not-be-used');
    const app = buildControlPlaneApp({
      authMode: 'dev',
      objectStoreRoot: path.join(tmpDir, 'objects'),
      secretResolver,
    });

    try {
      const project = (
        await app.inject({
          method: 'POST',
          url: '/api/v1/projects',
          payload: {
            forgeKind: 'github',
            forgeInstance: 'github.com',
            forgeRepoId: 'acme/secrets',
            forgeSecretRef: 'vault://secret/forge/acme#token',
          },
        })
      ).json();
      const response = await app.inject({
        method: 'POST',
        url: `/api/v1/projects/${project.id}/issue-intakes/42/triage`,
        payload: {
          enqueueSpecAuthoring: true,
          metadata: {
            issueSnapshot: {
              issueNumber: '42',
              title: 'Issue 42',
              issueUrl: 'https://github.com/acme/secrets/issues/42',
              body: 'Need a fix',
              labels: [],
              comments: [],
            },
          },
        },
      });

      expect(response.statusCode).toBe(412);
      expect(response.json().error).toBe('MISSING_BASE_SHA');
      expect(secretResolver.resolve).toHaveBeenCalledWith(
        'vault://secret/forge/acme#token',
      );
      expect(readRef).toHaveBeenCalledTimes(1);
    } finally {
      readRef.mockRestore();
      vi.unstubAllEnvs();
      await app.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('exposes healthz with all 4 enterprise forges and enforces OIDC in production mode', async () => {
    const app = buildControlPlaneApp({ authMode: 'oidc' });
    const health = await app.inject({ method: 'GET', url: '/healthz' });
    expect(health.statusCode).toBe(200);
    expect(health.json().forges).toEqual(['github', 'ghe', 'gitlab', 'gitea']);

    const unauth = await app.inject({ method: 'GET', url: '/api/v1/forges' });
    expect(unauth.statusCode).toBe(401);

    // 010: Worker endpoints MUST fail closed in AUTH_MODE=oidc without valid WORKER_AUTH_TOKEN
    const unauthWorker = await app.inject({
      method: 'POST',
      url: '/api/v1/worker/claim',
      payload: { workerId: 'rogue-worker' },
    });
    expect(unauthWorker.statusCode).toBe(401);
    await app.close();
  });

  it('010: enforces worker Bearer auth, blocks worker system-task claims, and fails closed on missing exitCode / expectedDiffSha', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-cp-sec-'));
    const repoDir = path.join(tmpDir, 'repo');
    const changeDir = path.join(repoDir, 'openspec', 'changes', '010-sec');
    fs.mkdirSync(changeDir, { recursive: true });
    fs.writeFileSync(
      path.join(changeDir, 'proposal.md'),
      '# Proposal: Sec Check\n\n## Target Paths\n- `src/sec.ts`\n\n## Acceptance Criteria\n- Passes\n\n## Verification Commands\n- `pnpm test`\n',
    );

    const app = buildControlPlaneApp({
      authMode: 'dev',
      workerAuthToken: 'super-secret-worker-token',
      objectStoreRoot: path.join(tmpDir, 'objects'),
    });

    try {
      // Missing or wrong worker token -> 401
      const badWorker = await app.inject({
        method: 'POST',
        url: '/api/v1/worker/claim',
        headers: { authorization: 'Bearer wrong-token' },
        payload: { workerId: 'w1' },
      });
      expect(badWorker.statusCode).toBe(401);

      const proj = (
        await app.inject({
          method: 'POST',
          url: '/api/v1/projects',
          payload: {
            forgeKind: 'github',
            forgeInstance: 'github.com',
            forgeRepoId: 'acme/sec',
            localRepoPath: repoDir,
          },
        })
      ).json();
      const sync = (
        await app.inject({
          method: 'POST',
          url: `/api/v1/projects/${proj.id}/sync-specs`,
          payload: { sourceSha: '1'.repeat(40) },
        })
      ).json();
      const runRes = (
        await app.inject({
          method: 'POST',
          url: '/api/v1/runs',
          payload: { projectId: proj.id, specId: sync.created[0].id },
        })
      ).json();
      const runId = runRes.run.id;

      const workerHeaders = { authorization: 'Bearer super-secret-worker-token' };
      const claim1 = (
        await app.inject({
          method: 'POST',
          url: '/api/v1/worker/claim',
          headers: workerHeaders,
          payload: { workerId: 'w1' },
        })
      ).json().claimed;
      expect(claim1.task.nodeKey).toBe('implement');

      const headSha = 'a'.repeat(40);
      const diffSha = 'b'.repeat(64);
      const c1 = await app.inject({
        method: 'POST',
        url: '/api/v1/worker/complete',
        headers: workerHeaders,
        payload: {
          orgId: claim1.run.orgId,
          runId,
          taskId: claim1.task.id,
          generation: 1,
          leaseEpoch: claim1.task.leaseEpoch,
          leaseOwner: 'w1',
          status: 'succeeded',
          headSha,
          diffSha,
          unifiedDiff: 'diff --git a/src/sec.ts b/src/sec.ts\n+1\n',
        },
      });
      expect(c1.statusCode).toBe(200);

      // Claim verify script
      const claim2 = (
        await app.inject({
          method: 'POST',
          url: '/api/v1/worker/claim',
          headers: workerHeaders,
          payload: { workerId: 'w1' },
        })
      ).json().claimed;
      expect(claim2.task.nodeKey).toBe('verify');

      // Missing exitCode -> MUST fail closed (400)
      const missingExit = await app.inject({
        method: 'POST',
        url: '/api/v1/worker/complete',
        headers: workerHeaders,
        payload: {
          orgId: claim2.run.orgId,
          runId,
          taskId: claim2.task.id,
          generation: 1,
          leaseEpoch: claim2.task.leaseEpoch,
          leaseOwner: 'w1',
          status: 'succeeded',
          headSha,
          diffSha,
        },
      });
      expect(missingExit.statusCode).toBe(400);

      // Mismatched verifier diffSha -> MUST fail closed (409)
      const badDiff = await app.inject({
        method: 'POST',
        url: '/api/v1/worker/complete',
        headers: workerHeaders,
        payload: {
          orgId: claim2.run.orgId,
          runId,
          taskId: claim2.task.id,
          generation: 1,
          leaseEpoch: claim2.task.leaseEpoch,
          leaseOwner: 'w1',
          status: 'succeeded',
          headSha,
          diffSha: 'c'.repeat(64),
          exitCode: 0,
        },
      });
      expect(badDiff.statusCode).toBe(409);

      // Valid verify completion -> awaiting_review
      const goodVerify = await app.inject({
        method: 'POST',
        url: '/api/v1/worker/complete',
        headers: workerHeaders,
        payload: {
          orgId: claim2.run.orgId,
          runId,
          taskId: claim2.task.id,
          generation: 1,
          leaseEpoch: claim2.task.leaseEpoch,
          leaseOwner: 'w1',
          status: 'succeeded',
          headSha,
          diffSha,
          exitCode: 0,
        },
      });
      expect(goodVerify.statusCode).toBe(200);

      // Approve WITHOUT expectedDiffSha -> MUST fail closed (412)
      const noDiffApprove = await app.inject({
        method: 'POST',
        url: `/api/v1/runs/${runId}/approve`,
        payload: { expectedGeneration: 1, expectedHeadSha: headSha },
      });
      expect(noDiffApprove.statusCode).toBe(412);

      // Approve WITH exact expectedDiffSha -> advances to publishing (publish system task ready)
      const okApprove = await app.inject({
        method: 'POST',
        url: `/api/v1/runs/${runId}/approve`,
        payload: { expectedGeneration: 1, expectedHeadSha: headSha, expectedDiffSha: diffSha },
      });
      expect(okApprove.statusCode).toBe(200);
      expect(okApprove.json().run.state).toBe('publishing');

      // Worker MUST NOT be able to claim the ready 'system' publish task
      const claimSystem = await app.inject({
        method: 'POST',
        url: '/api/v1/worker/claim',
        headers: workerHeaders,
        payload: { workerId: 'w1' },
      });
      expect(claimSystem.statusCode).toBe(200);
      expect(claimSystem.json().claimed).toBeNull();
    } finally {
      await app.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('014-016: exposes metrics, run controls (cancel/retry/rebase), issue compiler, cross-model review gate, and enforced batch waves', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-cp-w5-'));
    const repoDir = path.join(tmpDir, 'repo');
    for (const key of ['001-overlap-a', '002-overlap-b']) {
      const dir = path.join(repoDir, 'openspec', 'changes', key);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'proposal.md'),
        `# Proposal: ${key}\n\n## Target Paths\n- \`src/shared.ts\`\n\n## Acceptance Criteria\n- Passes\n\n## Verification Commands\n- \`pnpm test\`\n`,
      );
    }

    const app = buildControlPlaneApp({
      authMode: 'dev',
      objectStoreRoot: path.join(tmpDir, 'objects'),
    });

    try {
      const proj = (
        await app.inject({
          method: 'POST',
          url: '/api/v1/projects',
          payload: {
            forgeKind: 'github',
            forgeInstance: 'github.com',
            forgeRepoId: 'acme/waves',
            localRepoPath: repoDir,
          },
        })
      ).json();
      const sync = (
        await app.inject({
          method: 'POST',
          url: `/api/v1/projects/${proj.id}/sync-specs`,
          payload: { sourceSha: '1'.repeat(40) },
        })
      ).json();
      expect(sync.created).toHaveLength(2);

      // Enforced Wave Barrier: overlapping specs split into Wave 1 & Wave 2, only Wave 1 claimable initially
      const batch = (
        await app.inject({
          method: 'POST',
          url: '/api/v1/batches',
          payload: {
            projectId: proj.id,
            specIds: sync.created.map((s: { id: string }) => s.id),
            enforceWaveBarrier: true,
          },
        })
      ).json();
      expect(batch.waveBarrierEnforced).toBe(true);
      expect(batch.waves).toHaveLength(2);

      const claimA = (
        await app.inject({ method: 'POST', url: '/api/v1/worker/claim', payload: { workerId: 'w1' } })
      ).json().claimed;
      const claimB = (
        await app.inject({ method: 'POST', url: '/api/v1/worker/claim', payload: { workerId: 'w2' } })
      ).json().claimed;
      expect(claimA).not.toBeNull();
      expect(claimB).toBeNull(); // Wave 2 held behind barrier!

      // Cancel & Retry run controls
      const cancelRes = await app.inject({
        method: 'POST',
        url: `/api/v1/runs/${claimA.run.id}/cancel`,
        payload: { reason: 'operator_abort' },
      });
      expect(cancelRes.statusCode).toBe(200);
      expect(cancelRes.json().run.state).toBe('cancelled');

      const retryRes = await app.inject({
        method: 'POST',
        url: `/api/v1/runs/${claimA.run.id}/retry`,
        payload: {},
      });
      expect(retryRes.statusCode).toBe(200);
      expect(retryRes.json().run.generation).toBe(2);

      // Cross-model review endpoint blocks self/same-family review
      const revFail = await app.inject({
        method: 'POST',
        url: '/api/v1/review/evaluate',
        payload: {
          implementerBackend: 'codex',
          reviewerBackend: 'opencode',
          reviewerModelRoute: 'openai/gpt-5',
          rawOutput: '{"verdict":"approve","summary":"ok","findings":[]}',
        },
      });
      expect(revFail.statusCode).toBe(200);
      expect(revFail.json().gate.passed).toBe(false);

      // Issue -> OpenSpec compiler endpoint
      const compiled = await app.inject({
        method: 'POST',
        url: '/api/v1/specs/compile-issue',
        payload: {
          issueNumber: 99,
          title: 'Fix auth timeout',
          body: 'Fix timeout in `src/auth.ts`',
        },
      });
      expect(compiled.statusCode).toBe(200);
      expect(compiled.json().lint.ready).toBe(true);

      // Prometheus /metrics endpoint
      const metricsRes = await app.inject({ method: 'GET', url: '/metrics' });
      expect(metricsRes.statusCode).toBe(200);
      expect(metricsRes.body).toContain('aidevos_runs_dispatched_total 2');
    } finally {
      await app.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('syncs repo-native OpenSpecs idempotently, increments revision on edit, and triggers via GitHub push webhook', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-cp-sync-'));
    const repoDir = path.join(tmpDir, 'repo');
    const objectsDir = path.join(tmpDir, 'objects');
    const changeDir = path.join(repoDir, 'openspec', 'changes', '001-demo-sync');
    fs.mkdirSync(changeDir, { recursive: true });
    fs.writeFileSync(
      path.join(changeDir, 'proposal.md'),
      '# Proposal: Demo Sync\n\n## Target Paths\n- `src/a.ts`\n\n## Acceptance Criteria\n- Passes\n\n## Verification Commands\n- `pnpm test`\n',
    );

    const app = buildControlPlaneApp({
      authMode: 'dev',
      objectStoreRoot: objectsDir,
      webhookSecrets: { github: 'gh-webhook-secret' },
    });

    try {
      const projRes = await app.inject({
        method: 'POST',
        url: '/api/v1/projects',
        payload: {
          forgeKind: 'github',
          forgeInstance: 'github.com',
          forgeRepoId: 'cmzz/open-aidevos',
          localRepoPath: repoDir,
        },
      });
      expect(projRes.statusCode).toBe(201);
      const project = projRes.json();

      // 1st sync -> creates revision 1 (frozen)
      const sync1 = await app.inject({
        method: 'POST',
        url: `/api/v1/projects/${project.id}/sync-specs`,
        payload: { sourceSha: '1'.repeat(40) },
      });
      expect(sync1.statusCode).toBe(200);
      expect(sync1.json().created).toHaveLength(1);
      expect(sync1.json().created[0]).toMatchObject({
        changeKey: '001-demo-sync',
        revision: 1,
        state: 'frozen',
        sourceSha: '1'.repeat(40),
      });

      // 2nd sync with identical content -> idempotent unchanged
      const sync2 = await app.inject({
        method: 'POST',
        url: `/api/v1/projects/${project.id}/sync-specs`,
        payload: { sourceSha: '1'.repeat(40) },
      });
      expect(sync2.json().created).toHaveLength(0);
      expect(sync2.json().unchanged).toHaveLength(1);

      // Modify spec in source repo & trigger via signed GitHub push webhook -> creates revision 2
      fs.writeFileSync(
        path.join(changeDir, 'proposal.md'),
        '# Proposal: Demo Sync v2\n\n## Target Paths\n- `src/a.ts`\n- `src/b.ts`\n\n## Acceptance Criteria\n- Passes v2\n\n## Verification Commands\n- `pnpm test`\n',
      );
      const pushBody = JSON.stringify({
        ref: 'refs/heads/main',
        after: '2'.repeat(40),
        repository: {
          full_name: 'cmzz/open-aidevos',
          html_url: 'https://github.com/cmzz/open-aidevos',
        },
        commits: [{ modified: ['openspec/changes/001-demo-sync/proposal.md'] }],
      });
      const sig = `sha256=${crypto.createHmac('sha256', 'gh-webhook-secret').update(pushBody).digest('hex')}`;

      const hookRes = await app.inject({
        method: 'POST',
        url: '/api/v1/webhooks/github',
        headers: {
          'content-type': 'application/json',
          'x-hub-signature-256': sig,
          'x-github-delivery': 'delivery-push-1',
        },
        payload: pushBody,
      });
      expect(hookRes.statusCode).toBe(200);
      expect(hookRes.json().synced).toBe(true);
      expect(hookRes.json().summary.created[0]).toMatchObject({
        changeKey: '001-demo-sync',
        revision: 2,
        sourceSha: '2'.repeat(40),
      });

      // Both revision 1 and revision 2 preserved intact
      const allRevs = await app.inject({
        method: 'GET',
        url: `/api/v1/projects/${project.id}/specs?latestOnly=false`,
      });
      expect(allRevs.json().specs.map((s: { revision: number }) => s.revision)).toEqual([2, 1]);
    } finally {
      await app.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('archives an OpenSpec when its change directory moves under archive on re-sync', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-cp-archive-'));
    const repoDir = path.join(tmpDir, 'repo');
    const objectsDir = path.join(tmpDir, 'objects');
    const changeDir = path.join(repoDir, 'openspec', 'changes', '025-archive-sync');
    fs.mkdirSync(changeDir, { recursive: true });
    fs.writeFileSync(path.join(changeDir, 'proposal.md'), '# Archive sync\n\n## Target Paths\n- `src/a.ts`\n');
    const app = buildControlPlaneApp({ authMode: 'dev', objectStoreRoot: objectsDir });
    try {
      const projectRes = await app.inject({
        method: 'POST',
        url: '/api/v1/projects',
        payload: {
          forgeKind: 'github',
          forgeInstance: 'github.com',
          forgeRepoId: 'cmzz/archive',
          localRepoPath: repoDir,
        },
      });
      expect(projectRes.statusCode).toBe(201);
      const project = projectRes.json();
      const first = await app.inject({
        method: 'POST',
        url: `/api/v1/projects/${project.id}/sync-specs`,
        payload: { sourceSha: 'a'.repeat(40) },
      });
      expect(first.statusCode).toBe(200);
      expect(first.json().created[0].changeKey).toBe('025-archive-sync');
      fs.mkdirSync(path.join(repoDir, 'openspec', 'changes', 'archive'), { recursive: true });
      fs.renameSync(changeDir, path.join(repoDir, 'openspec', 'changes', 'archive', '025-archive-sync'));
      const second = await app.inject({
        method: 'POST',
        url: `/api/v1/projects/${project.id}/sync-specs`,
        payload: { sourceSha: 'b'.repeat(40) },
      });
      expect(second.statusCode).toBe(200);
      expect(second.json().archived).toContain('025-archive-sync');
      const specs = await app.inject({
        method: 'GET',
        url: `/api/v1/projects/${project.id}/specs`,
      });
      expect(specs.statusCode).toBe(200);
      expect(specs.json().specs).toHaveLength(1);
      expect(specs.json().specs[0]).toMatchObject({
        id: first.json().created[0].id,
        changeKey: '025-archive-sync',
        state: 'archived',
      });
    } finally {
      await app.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('overrides verifier commands from OpenSpec and feeds g1 failure logs back to g2 rework claim', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-rework-fb-'));
    const changeDir = path.join(tmpDir, 'openspec', 'changes', '019-polyglot-rework');
    fs.mkdirSync(changeDir, { recursive: true });
    fs.writeFileSync(
      path.join(changeDir, 'proposal.md'),
      '# Proposal: Polyglot Python Fix\n\n## Target Paths\n- `app/billing.py`\n\n## Acceptance Criteria\n- pytest passes\n\n## Verification Commands\n- `pytest -q tests/test_billing.py`\n',
    );

    const app = await buildControlPlaneApp({
      authMode: 'dev',
      objectStoreRoot: path.join(tmpDir, 'objects'),
    });

    try {
      const proj = (
        await app.inject({
          method: 'POST',
          url: '/api/v1/projects',
          payload: {
            forgeKind: 'github',
            forgeInstance: 'github.com',
            forgeRepoId: 'acme/py-service',
            defaultBranch: 'main',
            localRepoPath: tmpDir,
          },
        })
      ).json();

      const synced = (
        await app.inject({
          method: 'POST',
          url: `/api/v1/projects/${proj.id}/sync-specs`,
          payload: { sourceSha: 'a'.repeat(40) },
        })
      ).json();
      const specId = synced.created[0].id;
      expect(synced.created[0].verificationCommands).toEqual(['pytest -q tests/test_billing.py']);

      const runRes = await app.inject({
        method: 'POST',
        url: '/api/v1/runs',
        payload: { projectId: proj.id, specId, templateSlug: 'standard-feature' },
      });
      expect(runRes.statusCode).toBe(201);
      const runId = runRes.json().run.id;

      // 1. Worker claims g1 implement
      const claim1 = (await app.inject({ method: 'POST', url: '/api/v1/worker/claim', payload: { workerId: 'w1' } })).json().claimed;
      expect(claim1.task.nodeKey).toBe('implement');
      expect(claim1.previousFailureFeedback).toEqual([]);
      expect(claim1.candidateBundleUri).toBeNull();
      expect(claim1.candidateBundleDigest).toBeNull();

      await app.inject({
        method: 'POST',
        url: '/api/v1/worker/complete',
        payload: {
          orgId: claim1.run.orgId,
          runId,
          taskId: claim1.task.id,
          generation: 1,
          leaseEpoch: claim1.task.leaseEpoch,
          leaseOwner: 'w1',
          status: 'succeeded',
          headSha: 'b'.repeat(40),
          diffSha: 'c'.repeat(64),
          bundleDigest: 'd'.repeat(64),
          bundleUri: 's3://candidate-store/bundles/org/run/g1/task-e1-candidate.bundle',
          unifiedDiff: 'diff --git a/app/billing.py b/app/billing.py\n@@ -1 +1 @@\n-x=1\n+x=2\n',
        },
      });

      // 2. Worker claims g1 verify -> MUST receive OpenSpec's pytest command instead of pnpm test!
      const claimVerify = (await app.inject({ method: 'POST', url: '/api/v1/worker/claim', payload: { workerId: 'w1' } })).json().claimed;
      expect(claimVerify.task.nodeKey).toBe('verify');
      expect(claimVerify.task.input.commands).toEqual(['pytest -q tests/test_billing.py']);
      expect(claimVerify.candidateBundleUri).toBe(
        's3://candidate-store/bundles/org/run/g1/task-e1-candidate.bundle',
      );
      expect(claimVerify.candidateBundleDigest).toBe('d'.repeat(64));

      // Verifier fails -> triggers failure_loop to g2 AND persists failed verification log
      const failRes = await app.inject({
        method: 'POST',
        url: '/api/v1/worker/complete',
        payload: {
          orgId: claimVerify.run.orgId,
          runId,
          taskId: claimVerify.task.id,
          generation: 1,
          leaseEpoch: claimVerify.task.leaseEpoch,
          leaseOwner: 'w1',
          status: 'failed',
          failureCode: 'verification_failed',
          exitCode: 1,
          headSha: 'b'.repeat(40),
          diffSha: 'c'.repeat(64),
          output: {
            commands: ['pytest -q tests/test_billing.py'],
            logs: 'FAILED tests/test_billing.py::test_tax - AssertionError: assert 10 == 12',
          },
        },
      });
      expect(failRes.statusCode).toBe(200);
      expect(failRes.json().action).toBe('rework_loop');
      expect(failRes.json().run.generation).toBe(2);

      // 3. Worker claims g2 implement -> MUST receive exact g1 failure log in previousFailureFeedback!
      const claim2 = (await app.inject({ method: 'POST', url: '/api/v1/worker/claim', payload: { workerId: 'w1' } })).json().claimed;
      expect(claim2.run.generation).toBe(2);
      expect(claim2.task.nodeKey).toBe('implement');
      expect(claim2.candidateBundleUri).toBe(
        's3://candidate-store/bundles/org/run/g1/task-e1-candidate.bundle',
      );
      expect(claim2.candidateBundleDigest).toBe('d'.repeat(64));
      expect(claim2.previousFailureFeedback).toHaveLength(1);
      expect(claim2.previousFailureFeedback[0]).toMatchObject({
        generation: 1,
        kind: 'verification',
        exitCode: 1,
        failureCode: 'verification_failed',
      });
      expect(claim2.previousFailureFeedback[0].logs).toContain('AssertionError: assert 10 == 12');
    } finally {
      await app.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
