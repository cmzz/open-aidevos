import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Pool } from 'pg';
import { DagSchedulerEngine } from '@aidevos-open/orchestration';
import { afterEach, describe, expect, it } from 'vitest';
import { buildControlPlaneApp } from './app.js';

const temporaryDirectories: string[] = [];

function makeTemporaryDirectory(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-capacity-api-'));
  temporaryDirectories.push(directory);
  return directory;
}

function createCapacityFixture(): {
  app: ReturnType<typeof buildControlPlaneApp>;
  scheduler: DagSchedulerEngine;
  objectStoreRoot: string;
} {
  const objectStoreRoot = makeTemporaryDirectory();
  const scheduler = new DagSchedulerEngine();

  for (const orgId of ['org-alpha', 'org-beta']) {
    const template = scheduler.registerTemplate(orgId, {
      slug: 'capacity-test',
      version: 1,
      name: 'Capacity Test',
      nodes: [
        { key: 'implement', kind: 'agent', backend: 'codex' },
        { key: 'verify', kind: 'script', commands: ['pnpm test'] },
      ],
      edges: [{ from: 'implement', to: 'verify', kind: 'success', maxLoops: 0 }],
    });
    const runCount = orgId === 'org-alpha' ? 2 : 1;
    for (let index = 0; index < runCount; index += 1) {
      scheduler.createRun({
        orgId,
        projectId: `project-${orgId}`,
        specId: `spec-${orgId}-${index}`,
        specChangeKey: `capacity-${orgId}-${index}`,
        specBundleSha: String(index + 1).repeat(64),
        templateId: template.id,
        requestKey: `capacity-${orgId}-${index}`,
        targetRef: 'refs/heads/main',
        baseSha: String(index + 1).padStart(40, '1'),
      });
    }
  }

  expect(
    scheduler.claimNextTask({
      orgId: 'org-alpha',
      workerId: 'capacity-worker',
    }),
  ).not.toBeNull();

  return {
    app: buildControlPlaneApp({
      authMode: 'dev',
      objectStoreRoot,
      scheduler,
    }),
    scheduler,
    objectStoreRoot,
  };
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe('GET /api/v1/capacity', () => {
  it('reports org-scoped queued and running capacity in memory without commercial fields', async () => {
    const fixture = createCapacityFixture();

    try {
      const alphaResponse = await fixture.app.inject({
        method: 'GET',
        url: '/api/v1/capacity',
        headers: { 'x-org-id': 'org-alpha' },
      });
      const betaResponse = await fixture.app.inject({
        method: 'GET',
        url: '/api/v1/capacity',
        headers: { 'x-org-id': 'org-beta' },
      });

      expect(alphaResponse.statusCode).toBe(200);
      expect(alphaResponse.json()).toEqual({
        quotaPolicies: [
          {
            id: 'default',
            scope: 'org',
            maxConcurrentRuns: 10,
            maxConcurrentTasks: 20,
            maxReworkLoops: 2,
            sandboxTimeoutSec: 900,
          },
        ],
        activeRuns: 1,
        queuedRuns: 1,
        activeLocks: [],
      });
      expect(betaResponse.statusCode).toBe(200);
      expect(betaResponse.json()).toMatchObject({
        activeRuns: 0,
        queuedRuns: 1,
        activeLocks: [],
      });
      expect(alphaResponse.body).not.toMatch(/billing|pricing|payment|commercial/i);
    } finally {
      await fixture.app.close();
    }
  });

  it('reads quota, run, and active-lock rows inside an org-scoped RLS transaction', async () => {
    const queries: Array<{ sql: string; values: readonly unknown[] }> = [];
    const client = {
      async query(sql: string, values: readonly unknown[] = []) {
        queries.push({ sql, values });
        if (sql.includes('FROM quota_policies')) {
          return {
            rows: [
              {
                org_id: 'org-pg',
                max_active_tasks: 24,
                max_run_seconds: 1200,
              },
            ],
          };
        }
        if (sql.includes('FROM runs')) {
          return {
            rows: [
              { state: 'running', count: '2' },
              { state: 'publishing', count: '1' },
              { state: 'awaiting_review', count: '1' },
              { state: 'queued', count: '3' },
            ],
          };
        }
        if (sql.includes('FROM resource_locks')) {
          return {
            rows: [
              {
                lock_key: 'migration:shared',
                run_id: 'run-1',
                task_id: 'task-1',
                lease_epoch: '12',
                lease_until: new Date('2026-12-02T12:00:00.000Z'),
              },
            ],
          };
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
    const app = buildControlPlaneApp({
      authMode: 'dev',
      objectStoreRoot: makeTemporaryDirectory(),
      pool,
    });

    try {
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/capacity',
        headers: { 'x-org-id': 'org-pg' },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        quotaPolicies: [
          {
            id: 'org-pg',
            scope: 'org',
            maxConcurrentTasks: 24,
            sandboxTimeoutSec: 1200,
          },
        ],
        activeRuns: 4,
        queuedRuns: 3,
        activeLocks: [
          {
            lockKey: 'migration:shared',
            runId: 'run-1',
            taskId: 'task-1',
            leaseEpoch: 12,
            leaseUntil: '2026-12-02T12:00:00.000Z',
          },
        ],
      });
      expect(
        queries.some(
          (query) =>
            query.sql.includes("set_config('app.org_id'") &&
            query.values.length === 1 &&
            query.values[0] === 'org-pg',
        ),
      ).toBe(true);
    } finally {
      await app.close();
    }
  });
});
