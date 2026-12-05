import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import type { Pool } from 'pg';
import type { GitForgeAdapter } from '@aidevos-open/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createAccountRepository,
  generatePersonalAccessToken,
  generateSessionToken,
  hashSessionToken,
  serializeSessionCookie,
} from './auth/accounts.js';
import { buildControlPlaneApp } from './app.js';
import { InMemorySpecStore } from './spec-sync-service.js';
import { registerSettingsRoutes } from './settings-routes.js';

const temporaryDirectories: string[] = [];
const DEFAULT_ORG_ID = '00000000-0000-0000-0000-000000000001';

function makeTemporaryDirectory(prefix = 'aidevos-settings-'): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(() => {
  vi.unstubAllEnvs();
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

function validWorkflowDefinition() {
  return {
    slug: 'settings-verified-flow',
    version: 1,
    name: 'Settings Verified Flow',
    nodes: [
      { key: 'implement', kind: 'agent', backend: 'codex' },
      { key: 'verify', kind: 'script', commands: ['pnpm test'] },
    ],
    edges: [{ from: 'implement', to: 'verify', kind: 'success', maxLoops: 0 }],
  };
}

function forgeAdapterStub(headSha = 'a'.repeat(40)): GitForgeAdapter {
  return {
    kind: 'github',
    async capabilities() {
      return {
        supportsMergeQueue: true,
        supportsExactShaCheck: true,
        supportsDraftReviews: true,
        reviewTerm: 'PR',
      };
    },
    async grant() {
      return {
        handleId: 'test-handle',
        scope: 'clone',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        token: '',
      };
    },
    async readRef() {
      return headSha;
    },
    async pushExact() {
      throw new Error('not used');
    },
    async upsertReview() {
      throw new Error('not used');
    },
    async writeCheck() {
      throw new Error('not used');
    },
    async enqueueMerge() {
      throw new Error('not used');
    },
    async verifyAndNormalizeWebhook() {
      throw new Error('not used');
    },
  } as GitForgeAdapter;
}

describe('settings backend CRUD in memory mode', () => {
  it('updates org routing settings and rejects raw secrets fail-closed', async () => {
    const app = buildControlPlaneApp({
      authMode: 'dev',
      objectStoreRoot: makeTemporaryDirectory(),
    });

    try {
      const initial = await app.inject({ method: 'GET', url: '/api/v1/settings' });
      expect(initial.statusCode).toBe(200);
      expect(initial.json()).toEqual({ settings: { routingPresets: [] } });

      const updated = await app.inject({
        method: 'PUT',
        url: '/api/v1/settings',
        payload: {
          defaultLocale: 'en-US',
          defaultBackend: 'codex',
          defaultModel: 'model-primary',
          defaultReviewerModel: 'model-reviewer',
          routingPresets: [
            {
              id: 'primary',
              name: 'Primary',
              backend: 'codex',
              model: 'model-primary',
              reviewerBackend: 'codex',
              reviewerModel: 'model-reviewer',
              wireApi: 'responses',
              gatewayRoute: '/gateways/primary',
            },
          ],
        },
      });
      expect(updated.statusCode).toBe(200);
      expect(updated.json().settings.routingPresets).toHaveLength(1);
      expect(updated.json().settings.routingPresets[0]).toMatchObject({
        id: 'primary',
        wireApi: 'responses',
        gatewayRoute: '/gateways/primary',
      });

      const rejected = await app.inject({
        method: 'PUT',
        url: '/api/v1/settings',
        payload: {
          routingPresets: [
            {
              id: 'unsafe',
              name: 'Unsafe',
              backend: 'codex',
              model: 'model',
              apiKey: '{{SECRET_1aj8q4q2}}',
            },
          ],
        },
      });
      expect(rejected.statusCode).toBe(400);
      expect(rejected.json().error).toBe('raw_secret_forbidden');

      const rawModel = await app.inject({
        method: 'PUT',
        url: '/api/v1/settings',
        payload: {
          routingPresets: [
            {
              id: 'raw-value',
              name: 'Raw value',
              backend: 'codex',
              model: ['sk-', 'model-secret'].join(''),
            },
          ],
        },
      });
      expect(rawModel.statusCode).toBe(400);
    } finally {
      await app.close();
    }
  });

  it('rejects invalid coding and reviewer backend names', async () => {
    const app = buildControlPlaneApp({
      authMode: 'dev',
      objectStoreRoot: makeTemporaryDirectory(),
    });
    const invalidSettings = [
      { defaultBackend: 'unknown-backend', routingPresets: [] },
      {
        routingPresets: [
          {
            id: 'invalid-coding-backend',
            name: 'Invalid coding backend',
            backend: 'unknown-backend',
            model: 'model-primary',
          },
        ],
      },
      {
        routingPresets: [
          {
            id: 'invalid-reviewer-backend',
            name: 'Invalid reviewer backend',
            backend: 'codex',
            model: 'model-primary',
            reviewerBackend: 'unknown-backend',
          },
        ],
      },
    ];

    try {
      for (const settings of invalidSettings) {
        const rejected = await app.inject({
          method: 'PUT',
          url: '/api/v1/settings',
          payload: settings,
        });
        expect(rejected.statusCode).toBe(400);
        expect(rejected.json().error).toBe('invalid_request');
      }
    } finally {
      await app.close();
    }
  });

  it('discovers runtime backend and gateway capabilities without leaking health secrets', async () => {
    vi.stubEnv('DEFAULT_AGENT_BACKEND', 'opencode');
    vi.stubEnv('DEFAULT_AGENT_MODEL', 'gpt-5');
    vi.stubEnv('LLM_GATEWAY_ENDPOINT', 'https://gateway.example.test/routes/primary/v1');
    const app = Fastify();
    let probedUrl = '';
    registerSettingsRoutes(app, {
      specStore: new InMemorySpecStore(),
      gatewayHealthProbe: async (healthUrl) => {
        probedUrl = healthUrl;
        return {
          status: 'ok',
          mode: 'live-proxy',
          providers: { openai: true, anthropic: false },
          routes: [
            { id: 'primary-openai', protocol: 'openai' },
            { id: 'primary-anthropic', protocol: 'anthropic' },
          ],
          apiKey: ['sk-', 'gateway-health-secret'].join(''),
        };
      },
      resolveOrgId: () => 'org-capabilities',
      resolveActor: () => 'admin@example.test',
    });

    try {
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/settings/runtime-capabilities',
      });
      expect(response.statusCode).toBe(200);
      const capabilities = response.json().capabilities;
      expect(probedUrl).toBe('https://gateway.example.test/healthz');
      expect(capabilities.backends.map((backend: { id: string }) => backend.id)).toEqual([
        'codex',
        'claude-code',
        'opencode',
        'internal-cli',
        'acp',
        'demo',
      ]);
      expect(capabilities.defaults).toEqual({
        backend: 'opencode',
        model: 'gpt-5',
      });
      expect(capabilities.wireApis).toEqual(['responses', 'chat']);
      expect(capabilities.backends[2].recommendedModels).toEqual([
        'gpt-5',
        'gpt-5-codex',
        'claude-sonnet-4-5',
      ]);
      expect(capabilities.gateway).toEqual({
        configured: true,
        reachable: true,
        mode: 'live-proxy',
        providers: { openai: true, anthropic: false },
        routes: [
          { id: 'primary-openai', protocol: 'openai' },
          { id: 'primary-anthropic', protocol: 'anthropic' },
        ],
      });
      expect(JSON.stringify(capabilities)).not.toContain('gateway-health-secret');
    } finally {
      await app.close();
    }
  });

  it('returns empty gateway discovery when unconfigured or unreachable', async () => {
    vi.stubEnv('LLM_GATEWAY_ENDPOINT', 'https://gateway.example.test');
    const app = Fastify();
    const gatewayHealthProbe = vi.fn(async () => {
      throw new Error('gateway unavailable');
    });
    registerSettingsRoutes(app, {
      specStore: new InMemorySpecStore(),
      gatewayHealthProbe,
      resolveOrgId: () => 'org-unreachable',
      resolveActor: () => 'admin@example.test',
    });

    try {
      const unreachable = await app.inject({
        method: 'GET',
        url: '/api/v1/settings/runtime-capabilities',
      });
      expect(unreachable.statusCode).toBe(200);
      expect(unreachable.json().capabilities.gateway).toEqual({
        configured: true,
        reachable: false,
        mode: 'unknown',
        providers: { openai: false, anthropic: false },
        routes: [],
      });

      vi.stubEnv('LLM_GATEWAY_ENDPOINT', '');
      const unconfigured = await app.inject({
        method: 'GET',
        url: '/api/v1/settings/runtime-capabilities',
      });
      expect(unconfigured.statusCode).toBe(200);
      expect(unconfigured.json().capabilities.gateway).toEqual({
        configured: false,
        reachable: false,
        mode: 'unknown',
        providers: { openai: false, anthropic: false },
        routes: [],
      });
      expect(gatewayHealthProbe).toHaveBeenCalledTimes(1);
    } finally {
      await app.close();
    }
  });

  it('creates, updates, tests, reads refs, and deletes projects with strict secret references', async () => {
    const headSha = 'a'.repeat(40);
    const app = buildControlPlaneApp({
      authMode: 'dev',
      objectStoreRoot: makeTemporaryDirectory(),
      forgeAdapters: [forgeAdapterStub(headSha)],
      secretResolver: {
        async resolve(secretRef: string) {
          return secretRef === 'vault://projects/settings' ? 'resolved' : '';
        },
      },
    });

    try {
      const created = await app.inject({
        method: 'POST',
        url: '/api/v1/projects',
        payload: {
          forgeKind: 'github',
          forgeInstance: 'github.com',
          forgeRepoId: 'acme/settings',
          defaultBranch: 'main',
          forgeSecretRef: 'vault://projects/settings',
        },
      });
      expect(created.statusCode).toBe(201);
      const projectId = created.json().id as string;

      const rawSecret = await app.inject({
        method: 'POST',
        url: '/api/v1/projects',
        payload: {
          forgeKind: 'github',
          forgeInstance: 'github.com',
          forgeRepoId: 'acme/unsafe',
          forgeSecretRef: 'raw-secret',
        },
      });
      expect(rawSecret.statusCode).toBe(400);
      expect(rawSecret.json().error).toBe('invalid_secret_ref');

      const rawProjectField = await app.inject({
        method: 'POST',
        url: '/api/v1/projects',
        payload: {
          forgeKind: 'github',
          forgeInstance: 'github.com',
          forgeRepoId: 'acme/unsafe-field',
          forgeSecretRef: 'vault://projects/settings',
          apiKey: ['sk-', 'project-secret'].join(''),
        },
      });
      expect(rawProjectField.statusCode).toBe(400);
      expect(rawProjectField.json().error).toBe('raw_secret_forbidden');

      const patched = await app.inject({
        method: 'PATCH',
        url: `/api/v1/projects/${projectId}`,
        payload: {
          branch: 'release',
          instance: 'github.com',
          repoId: 'acme/settings',
          secretRef: 'vault://projects/settings',
          localRepoPath: '/workspace/settings',
        },
      });
      expect(patched.statusCode).toBe(200);
      expect(patched.json()).toMatchObject({
        defaultBranch: 'release',
        forgeSecretRef: 'vault://projects/settings',
        localRepoPath: '/workspace/settings',
      });

      const invalidPatch = await app.inject({
        method: 'PATCH',
        url: `/api/v1/projects/${projectId}`,
        payload: { secretRef: 'sk-project-secret' },
      });
      expect(invalidPatch.statusCode).toBe(400);
      expect(invalidPatch.json().error).toBe('invalid_secret_ref');

      const connection = await app.inject({
        method: 'POST',
        url: `/api/v1/projects/${projectId}/test-connection`,
      });
      expect(connection.statusCode).toBe(200);
      expect(connection.json()).toMatchObject({
        ok: true,
        defaultBranch: 'release',
        headSha,
      });

      const refs = await app.inject({
        method: 'GET',
        url: `/api/v1/projects/${projectId}/refs`,
      });
      expect(refs.statusCode).toBe(200);
      expect(refs.json()).toEqual({
        projectId,
        defaultBranch: 'release',
        headSha,
        refs: [{ name: 'refs/heads/release', sha: headSha }],
      });

      const deleted = await app.inject({
        method: 'DELETE',
        url: `/api/v1/projects/${projectId}`,
      });
      expect(deleted.statusCode).toBe(204);
      const missing = await app.inject({
        method: 'DELETE',
        url: `/api/v1/projects/${projectId}`,
      });
      expect(missing.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });

  it('runs tracker CRUD and connection tests while rejecting raw credentials', async () => {
    const app = buildControlPlaneApp({
      authMode: 'dev',
      objectStoreRoot: makeTemporaryDirectory(),
      secretResolver: {
        async resolve(secretRef: string) {
          return secretRef === 'env://LINEAR_TOKEN' ? 'resolved' : '';
        },
      },
    });

    try {
      const created = await app.inject({
        method: 'POST',
        url: '/api/v1/settings/trackers',
        payload: {
          trackerKind: 'linear',
          name: 'Linear',
          baseUrl: 'https://linear.example.test',
          secretRef: 'env://LINEAR_TOKEN',
          config: { team: 'platform' },
        },
      });
      expect(created.statusCode).toBe(201);
      const trackerId = created.json().id as string;

      const rawSecret = await app.inject({
        method: 'POST',
        url: '/api/v1/settings/trackers',
        payload: {
          trackerKind: 'jira',
          name: 'Unsafe Jira',
          baseUrl: 'https://jira.example.test',
          secretRef: 'jira-api-token',
          config: { apiToken: '{{SECRET_1aj8q4q2}}' },
        },
      });
      expect(rawSecret.statusCode).toBe(400);

      const listed = await app.inject({
        method: 'GET',
        url: '/api/v1/settings/trackers',
      });
      expect(listed.statusCode).toBe(200);
      expect(listed.json().trackers).toHaveLength(1);

      const patched = await app.inject({
        method: 'PATCH',
        url: `/api/v1/settings/trackers/${trackerId}`,
        payload: { name: 'Linear Engineering', enabled: false },
      });
      expect(patched.statusCode).toBe(200);
      expect(patched.json()).toMatchObject({ name: 'Linear Engineering', enabled: false });

      const tested = await app.inject({
        method: 'POST',
        url: `/api/v1/settings/trackers/${trackerId}/test`,
      });
      expect(tested.statusCode).toBe(200);
      expect(tested.json()).toMatchObject({ ok: true });

      const deleted = await app.inject({
        method: 'DELETE',
        url: `/api/v1/settings/trackers/${trackerId}`,
      });
      expect(deleted.statusCode).toBe(204);
    } finally {
      await app.close();
    }
  });

  it('updates engineering capacity policy and registers/toggles workflow templates', async () => {
    const app = buildControlPlaneApp({
      authMode: 'dev',
      objectStoreRoot: makeTemporaryDirectory(),
    });

    try {
      const validPolicy = {
        maxConcurrentRuns: 12,
        maxConcurrentTasks: 24,
        maxReworkLoops: 3,
        sandboxTimeoutSec: 1_200,
        dailyTokenBudget: 10_000_000,
      };
      const policy = await app.inject({
        method: 'PUT',
        url: '/api/v1/capacity/policy',
        payload: validPolicy,
      });
      expect(policy.statusCode).toBe(200);
      expect(policy.json()).toEqual({
        policy: { id: DEFAULT_ORG_ID, scope: 'org', ...validPolicy },
      });

      const invalidPolicy = await app.inject({
        method: 'PUT',
        url: '/api/v1/capacity/policy',
        payload: { ...validPolicy, maxConcurrentRuns: 0 },
      });
      expect(invalidPolicy.statusCode).toBe(400);

      const created = await app.inject({
        method: 'POST',
        url: '/api/v1/templates',
        payload: validWorkflowDefinition(),
      });
      expect(created.statusCode).toBe(201);
      expect(created.json()).toMatchObject({
        slug: 'settings-verified-flow',
        enabled: true,
      });

      const toggled = await app.inject({
        method: 'PATCH',
        url: `/api/v1/templates/${created.json().id}`,
        payload: { enabled: false },
      });
      expect(toggled.statusCode).toBe(200);
      expect(toggled.json()).toMatchObject({ id: created.json().id, enabled: false });

      const listed = await app.inject({ method: 'GET', url: '/api/v1/templates' });
      expect(
        listed
          .json()
          .templates.find((template: { id: string }) => template.id === created.json().id),
      ).toMatchObject({ enabled: false });
    } finally {
      await app.close();
    }
  });

  it('returns an idempotent lock release result and records memory audit events', async () => {
    const app = Fastify();
    const specStore = new InMemorySpecStore();
    const state = registerSettingsRoutes(app, {
      specStore,
      resolveOrgId: () => 'org-audit',
      resolveActor: () => 'admin@example.test',
    });
    state.setResourceLock('org-audit', {
      lockKey: 'migration:shared',
      runId: 'run-1',
      taskId: 'task-1',
      leaseEpoch: 4,
      leaseUntil: new Date(Date.now() + 60_000).toISOString(),
    });

    try {
      const released = await app.inject({
        method: 'DELETE',
        url: '/api/v1/capacity/locks/migration%3Ashared',
      });
      expect(released.statusCode).toBe(200);
      expect(released.json()).toEqual({ released: true, lockKey: 'migration:shared' });
      expect(state.listAuditEvents('org-audit')).toMatchObject([
        {
          eventType: 'resource_lock_released',
          actorSubject: 'admin@example.test',
          payload: { lockKey: 'migration:shared', runId: 'run-1', taskId: 'task-1' },
        },
      ]);

      const repeated = await app.inject({
        method: 'DELETE',
        url: '/api/v1/capacity/locks/migration%3Ashared',
      });
      expect(repeated.json()).toEqual({ released: false, lockKey: 'migration:shared' });
    } finally {
      await app.close();
    }
  });
});

describe('settings auth, RBAC, PostgreSQL, and SPA fallbacks', () => {
  it('recognizes valid local sessions and PATs without failing anonymous status checks', async () => {
    const accountRepository = createAccountRepository();
    const setup = await accountRepository.setup({
      orgId: 'org-local-settings',
      email: 'owner@example.test',
      displayName: 'Owner',
      password: 'correct horse battery staple',
    });
    const sessionToken = generateSessionToken();
    await accountRepository.createSession({
      userId: setup.user.id,
      activeOrgId: setup.membership.orgId,
      tokenHash: hashSessionToken(sessionToken),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    const sessionCookie = serializeSessionCookie(sessionToken);
    const pat = generatePersonalAccessToken();
    await accountRepository.createApiToken({
      orgId: setup.membership.orgId,
      userId: setup.user.id,
      name: 'settings-test',
      role: 'owner',
      tokenHash: pat.tokenHash,
    });
    const operator = await accountRepository.createMember({
      orgId: setup.membership.orgId,
      email: 'operator@example.test',
      displayName: 'Operator',
      role: 'maintainer',
      passwordHash: null,
    });
    const operatorToken = generateSessionToken();
    await accountRepository.createSession({
      userId: operator.user.id,
      activeOrgId: setup.membership.orgId,
      tokenHash: hashSessionToken(operatorToken),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });

    const app = buildControlPlaneApp({
      authMode: 'local',
      accountRepository,
      objectStoreRoot: makeTemporaryDirectory(),
    });

    try {
      const anonymous = await app.inject({ method: 'GET', url: '/api/v1/auth/status' });
      expect(anonymous.statusCode).toBe(200);
      expect(anonymous.json()).toMatchObject({ authenticated: false, setupRequired: false });

      const session = await app.inject({
        method: 'GET',
        url: '/api/v1/auth/status',
        headers: { cookie: sessionCookie },
      });
      expect(session.json().authenticated).toBe(true);

      const patStatus = await app.inject({
        method: 'GET',
        url: '/api/v1/auth/status',
        headers: { authorization: `Bearer ${pat.token}` },
      });
      expect(patStatus.json().authenticated).toBe(true);

      const policy = {
        maxConcurrentRuns: 2,
        maxConcurrentTasks: 4,
        maxReworkLoops: 1,
        sandboxTimeoutSec: 600,
        dailyTokenBudget: 1_000,
      };
      const denied = await app.inject({
        method: 'PUT',
        url: '/api/v1/capacity/policy',
        headers: { cookie: serializeSessionCookie(operatorToken) },
        payload: policy,
      });
      expect(denied.statusCode).toBe(403);
      expect(denied.json().error).toBe('org_admin_role_required');

      const deniedLockRelease = await app.inject({
        method: 'DELETE',
        url: '/api/v1/capacity/locks/migration%3Ashared',
        headers: { cookie: serializeSessionCookie(operatorToken) },
      });
      expect(deniedLockRelease.statusCode).toBe(403);
      expect(deniedLockRelease.json().error).toBe('org_admin_role_required');

      const allowed = await app.inject({
        method: 'PUT',
        url: '/api/v1/capacity/policy',
        headers: { cookie: sessionCookie },
        payload: policy,
      });
      expect(allowed.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('persists settings, tracker, policy, and lock mutations in org-scoped transactions', async () => {
    const queries: Array<{ sql: string; values: readonly unknown[] }> = [];
    const projectRow = {
      org_id: 'org-pg-settings',
      id: 'project-1',
      forge_kind: 'github',
      forge_instance: 'github.com',
      forge_repo_id: 'acme/settings',
      default_branch: 'main',
      forge_secret_ref: 'vault://projects/settings',
      settings: { localRepoPath: null },
    };
    const trackerRow = {
      org_id: 'org-pg-settings',
      id: 'tracker-1',
      tracker_kind: 'jira',
      name: 'Jira',
      base_url: 'https://jira.example.test',
      secret_ref: 'vault://trackers/jira',
      config: {},
      enabled: true,
      created_at: '2026-12-03T00:00:00.000Z',
      updated_at: '2026-12-03T00:00:00.000Z',
    };
    const client = {
      async query(sql: string, values: readonly unknown[] = []) {
        queries.push({ sql, values });
        if (sql.includes('SELECT settings FROM org_settings')) {
          return {
            rows: [{ settings: { defaultLocale: 'en-US', routingPresets: [] } }],
            rowCount: 1,
          };
        }
        if (sql.includes('INSERT INTO tracker_connections')) {
          return { rows: [trackerRow], rowCount: 1 };
        }
        if (sql.includes('DELETE FROM resource_locks')) {
          return {
            rows: [{ run_id: 'run-1', task_id: 'task-1', lease_epoch: '7' }],
            rowCount: 1,
          };
        }
        return { rows: [], rowCount: 0 };
      },
      release() {
        return undefined;
      },
    };
    const pool = {
      async connect() {
        return client;
      },
    } as unknown as Pool;
    const pgHeaders = { 'x-org-id': 'org-pg-settings' };
    const app = buildControlPlaneApp({
      authMode: 'dev',
      pool,
      objectStoreRoot: makeTemporaryDirectory(),
    });

    try {
      const settings = await app.inject({
        method: 'GET',
        url: '/api/v1/settings',
        headers: pgHeaders,
      });
      expect(settings.statusCode).toBe(200);
      expect(settings.json().settings).toEqual({
        defaultLocale: 'en-US',
        routingPresets: [],
      });

      const tracker = await app.inject({
        method: 'POST',
        url: '/api/v1/settings/trackers',
        headers: pgHeaders,
        payload: {
          trackerKind: 'jira',
          name: 'Jira',
          baseUrl: 'https://jira.example.test',
          secretRef: 'vault://trackers/jira',
        },
      });
      expect(tracker.statusCode).toBe(201);

      const policy = await app.inject({
        method: 'PUT',
        url: '/api/v1/capacity/policy',
        headers: pgHeaders,
        payload: {
          maxConcurrentRuns: 8,
          maxConcurrentTasks: 16,
          maxReworkLoops: 2,
          sandboxTimeoutSec: 900,
          dailyTokenBudget: 1_000_000,
        },
      });
      expect(policy.statusCode).toBe(200);

      const released = await app.inject({
        method: 'DELETE',
        url: '/api/v1/capacity/locks/migration%3Ashared',
        headers: pgHeaders,
      });
      expect(released.json()).toEqual({ released: true, lockKey: 'migration:shared' });

      expect(
        queries.filter(
          (query) =>
            query.sql.includes("set_config('app.org_id'") &&
            query.values[0] === 'org-pg-settings',
        ),
      ).toHaveLength(4);
      expect(queries.some((query) => query.sql.includes('INSERT INTO audit_events'))).toBe(true);
      expect(queries.some((query) => query.sql.includes('INSERT INTO quota_policies'))).toBe(true);
      const settingsInsert = queries.find((query) =>
        query.sql.includes('INSERT INTO org_settings'),
      );
      expect(settingsInsert?.values[1]).toBe(
        JSON.stringify({
          engineeringCapacityPolicy: {
            id: 'org-pg-settings',
            scope: 'org',
            maxConcurrentRuns: 8,
            maxConcurrentTasks: 16,
            maxReworkLoops: 2,
            sandboxTimeoutSec: 900,
            dailyTokenBudget: 1_000_000,
          },
        }),
      );
    } finally {
      await app.close();
    }
  });

  it('serves the SPA for all settings workspace entry routes', async () => {
    const webDistDir = makeTemporaryDirectory('aidevos-web-dist-');
    fs.writeFileSync(path.join(webDistDir, 'index.html'), '<!doctype html><title>Console</title>');
    const app = buildControlPlaneApp({
      authMode: 'dev',
      objectStoreRoot: makeTemporaryDirectory(),
      webDistDir,
    });

    try {
      for (const route of [
        '/inbox',
        '/runs',
        '/runs/run-1',
        '/settings',
        '/settings/general',
        '/login',
        '/setup',
      ]) {
        const response = await app.inject({ method: 'GET', url: route });
        expect(response.statusCode, route).toBe(200);
        expect(response.body).toContain('Console');
      }
    } finally {
      await app.close();
    }
  });
});
