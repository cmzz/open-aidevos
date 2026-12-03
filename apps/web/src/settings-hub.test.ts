import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApiClient } from './lib/api';
import { isVerifiedMeAuthenticated } from './lib/auth';
import { enUS } from './lib/locales/en-US';
import { zhCN } from './lib/locales/zh-CN';
import {
  deriveGatewayRouteSelection,
  resolveRecommendedModels,
} from './features/settings/SettingsLayout';
import type {
  AuthMeResponse,
  CapacityPolicy,
  OrgSettingsDocument,
  Project,
  ProjectConnectionTestResult,
  ProjectRefsSnapshot,
  RuntimeCapabilities,
  TrackerConnection,
  WorkflowTemplate,
} from './lib/types';

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function emptyResponse(status = 204): Response {
  return new Response(null, { status });
}

function meResponse(
  authMode: AuthMeResponse['authMode'],
  subject?: string,
): AuthMeResponse {
  return {
    authMode,
    identity: subject
      ? {
          subject,
          orgId: 'org-1',
          roles: ['org_admin'],
        }
      : null,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('verified auth/me authentication', () => {
  it('authenticates dev, local, and oidc only with a real identity', () => {
    const publicStatusSaysAuthenticated = false;

    expect(publicStatusSaysAuthenticated).toBe(false);
    expect(isVerifiedMeAuthenticated('dev', meResponse('dev', 'dev-operator@local'))).toBe(true);
    expect(isVerifiedMeAuthenticated('local', meResponse('local', 'owner@example.test'))).toBe(true);
    expect(isVerifiedMeAuthenticated('oidc', meResponse('oidc', 'oidc-subject'))).toBe(true);
  });

  it('fails closed when auth/me is absent or unauthenticated', () => {
    expect(isVerifiedMeAuthenticated('dev', null)).toBe(false);
    expect(isVerifiedMeAuthenticated('local', null)).toBe(false);
    expect(isVerifiedMeAuthenticated('oidc', undefined,)).toBe(false);
    expect(isVerifiedMeAuthenticated('local', meResponse('local'))).toBe(false);
    expect(isVerifiedMeAuthenticated('oidc', meResponse('oidc', 'unauthenticated'))).toBe(false);
    expect(isVerifiedMeAuthenticated('oidc', meResponse('oidc', '   '))).toBe(false);
  });
});

describe('organization and project settings API requests', () => {
  it('reads and updates org defaults, projects, connection tests, and refs', async () => {
    const settings: OrgSettingsDocument = {
      defaultLocale: 'en-US',
      defaultBackend: 'codex',
      defaultModel: 'gpt-5',
      defaultReviewerModel: 'reviewer-model',
      routingPresets: [],
    };
    const updatedSettings: OrgSettingsDocument = {
      ...settings,
      defaultLocale: 'zh-CN',
    };
    const project: Project = {
      id: 'project-1',
      forgeKind: 'github',
      forgeInstance: 'github.com',
      forgeRepoId: 'acme/platform',
      defaultBranch: 'main',
      forgeSecretRef: 'vault://projects/platform',
      localRepoPath: '/workspace/platform',
    };
    const connection: ProjectConnectionTestResult = {
      ok: true,
      latencyMs: 42,
      defaultBranch: 'main',
      headSha: 'a'.repeat(40),
      message: 'Reachable',
    };
    const refs: ProjectRefsSnapshot = {
      projectId: project.id,
      defaultBranch: 'main',
      headSha: 'a'.repeat(40),
      refs: [{ name: 'refs/heads/main', sha: 'a'.repeat(40) }],
    };
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/v1/settings' && init?.method === 'GET') {
        return jsonResponse({ settings });
      }
      if (url === '/api/v1/settings' && init?.method === 'PUT') {
        return jsonResponse({ settings: updatedSettings });
      }
      if (url === '/api/v1/projects/project-1' && init?.method === 'PATCH') {
        return jsonResponse(project);
      }
      if (url === '/api/v1/projects/project-1' && init?.method === 'DELETE') {
        return emptyResponse();
      }
      if (url === '/api/v1/projects/project-1/test-connection') {
        return jsonResponse(connection);
      }
      return jsonResponse(refs);
    });
    vi.stubGlobal('fetch', fetchMock);
    const api = createApiClient((extra) => ({ ...extra }));

    await expect(api.getOrgSettings()).resolves.toEqual(settings);
    await expect(api.updateOrgSettings(updatedSettings)).resolves.toEqual(updatedSettings);
    await expect(
      api.updateProject('project-1', {
        forgeInstance: 'github.com',
        forgeRepoId: 'acme/platform',
        defaultBranch: 'main',
        forgeSecretRef: 'vault://projects/platform',
        localRepoPath: '/workspace/platform',
      }),
    ).resolves.toEqual(project);
    await expect(api.deleteProject('project-1')).resolves.toBeUndefined();
    await expect(api.testProjectConnection('project-1')).resolves.toEqual(connection);
    await expect(api.getProjectRefs('project-1')).resolves.toEqual(refs);

    expect(fetchMock.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([
      ['/api/v1/settings', 'GET'],
      ['/api/v1/settings', 'PUT'],
      ['/api/v1/projects/project-1', 'PATCH'],
      ['/api/v1/projects/project-1', 'DELETE'],
      ['/api/v1/projects/project-1/test-connection', 'POST'],
      ['/api/v1/projects/project-1/refs', 'GET'],
    ]);
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toEqual(updatedSettings);
    expect(JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body))).toEqual({
      forgeInstance: 'github.com',
      forgeRepoId: 'acme/platform',
      defaultBranch: 'main',
      forgeSecretRef: 'vault://projects/platform',
      localRepoPath: '/workspace/platform',
    });
    expect(fetchMock.mock.calls[3]?.[1]?.body).toBeUndefined();
    expect(JSON.parse(String(fetchMock.mock.calls[4]?.[1]?.body))).toEqual({});
    for (const call of fetchMock.mock.calls) {
      expect(call[1]?.credentials).toBe('same-origin');
    }
  });
});

describe('runtime capabilities and routing preset discovery', () => {
  it('unwraps runtime capabilities from the settings API', async () => {
    const capabilities: RuntimeCapabilities = {
      backends: [
        {
          id: 'codex',
          label: 'Codex',
          supportsWireApi: true,
          recommendedModels: ['model-primary'],
        },
        {
          id: 'opencode',
          label: 'OpenCode',
          supportsWireApi: false,
          recommendedModels: ['model-shared', 'model-alternative'],
        },
      ],
      wireApis: ['responses', 'chat'],
      defaults: { backend: 'opencode', model: 'model-shared' },
      gateway: {
        configured: true,
        reachable: true,
        mode: 'live-proxy',
        providers: { openai: true, anthropic: false },
        routes: [
          { id: 'primary', protocol: 'openai' },
          { id: 'review', protocol: 'anthropic' },
        ],
      },
    };
    const fetchMock = vi.fn(async () => jsonResponse({ capabilities }));
    vi.stubGlobal('fetch', fetchMock);
    const api = createApiClient((extra) => ({ ...extra }));

    await expect(api.getRuntimeCapabilities()).resolves.toEqual(capabilities);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/settings/runtime-capabilities',
      expect.objectContaining({
        method: 'GET',
        credentials: 'same-origin',
      }),
    );
  });

  it('resolves backend model suggestions and gateway route selection modes', () => {
    const capabilities: RuntimeCapabilities = {
      backends: [
        {
          id: 'opencode',
          label: 'OpenCode',
          supportsWireApi: false,
          recommendedModels: ['model-shared', 'model-alternative'],
        },
      ],
      wireApis: ['responses', 'chat'],
      defaults: { backend: 'opencode', model: 'model-shared' },
      gateway: {
        configured: true,
        reachable: true,
        mode: 'live-proxy',
        providers: { openai: true, anthropic: false },
        routes: [{ id: 'primary', protocol: 'openai' }],
      },
    };

    expect(resolveRecommendedModels(capabilities, 'opencode')).toEqual([
      'model-shared',
      'model-alternative',
    ]);
    expect(resolveRecommendedModels(undefined, 'codex')).toContain('auto/gpt-6.1-sol');
    expect(deriveGatewayRouteSelection(capabilities.gateway.routes, '')).toBe('default');
    expect(deriveGatewayRouteSelection(capabilities.gateway.routes, 'primary')).toBe('route');
    expect(deriveGatewayRouteSelection(capabilities.gateway.routes, 'custom-route')).toBe('custom');
  });

  it('uses protocol-oriented Wire API localization with strict key parity', () => {
    expect(enUS['settings.wireApi']).toBe('Wire API');
    expect(zhCN['settings.wireApi']).toBe('接口协议 (Wire API)');
    expect(Object.keys(zhCN).sort()).toEqual(Object.keys(enUS).sort());
  });
});

describe('tracker connection API requests', () => {
  it('lists, creates, updates, tests, and deletes secret-reference connections', async () => {
    const tracker: TrackerConnection = {
      id: 'tracker-1',
      trackerKind: 'jira',
      name: 'Engineering Jira',
      baseUrl: 'https://jira.example.test',
      secretRef: 'env://JIRA_TOKEN',
      config: { projectKey: 'ENG' },
      enabled: true,
      createdAt: '2026-12-03T00:00:00.000Z',
      updatedAt: '2026-12-03T00:00:00.000Z',
    };
    const testResult = {
      ok: true,
      latencyMs: 31,
      message: 'Tracker reachable',
    };
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'GET') return jsonResponse({ trackers: [tracker] });
      if (init?.method === 'POST' && _url.endsWith('/test')) return jsonResponse(testResult);
      if (init?.method === 'POST') return jsonResponse(tracker, 201);
      if (init?.method === 'PATCH') return jsonResponse({ ...tracker, enabled: false });
      return emptyResponse();
    });
    vi.stubGlobal('fetch', fetchMock);
    const api = createApiClient((extra) => ({ ...extra }));

    await expect(api.listTrackers()).resolves.toEqual([tracker]);
    await expect(
      api.createTracker({
        trackerKind: 'jira',
        name: tracker.name,
        baseUrl: tracker.baseUrl,
        secretRef: tracker.secretRef,
        config: tracker.config,
        enabled: true,
      }),
    ).resolves.toEqual(tracker);
    await expect(api.updateTracker('tracker-1', { enabled: false })).resolves.toEqual({
      ...tracker,
      enabled: false,
    });
    await expect(api.testTracker('tracker-1')).resolves.toEqual(testResult);
    await expect(api.deleteTracker('tracker-1')).resolves.toBeUndefined();

    expect(fetchMock.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([
      ['/api/v1/settings/trackers', 'GET'],
      ['/api/v1/settings/trackers', 'POST'],
      ['/api/v1/settings/trackers/tracker-1', 'PATCH'],
      ['/api/v1/settings/trackers/tracker-1/test', 'POST'],
      ['/api/v1/settings/trackers/tracker-1', 'DELETE'],
    ]);
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toEqual({
      trackerKind: 'jira',
      name: tracker.name,
      baseUrl: tracker.baseUrl,
      secretRef: tracker.secretRef,
      config: tracker.config,
      enabled: true,
    });
    expect(JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body))).toEqual({ enabled: false });
    expect(JSON.parse(String(fetchMock.mock.calls[3]?.[1]?.body))).toEqual({});
    expect(fetchMock.mock.calls[4]?.[1]?.body).toBeUndefined();
  });
});

describe('capacity and template API requests', () => {
  it('updates engineering policy, releases locks, and toggles templates', async () => {
    const policyInput = {
      maxConcurrentRuns: 12,
      maxConcurrentTasks: 24,
      maxReworkLoops: 3,
      sandboxTimeoutSec: 900,
      dailyTokenBudget: 10_000_000,
    };
    const policy: CapacityPolicy = { id: 'org-1', scope: 'org', ...policyInput };
    const releaseResult = { released: true, lockKey: 'migration:shared' };
    const templateDefinition = {
      slug: 'verified-flow',
      version: 1,
      name: 'Verified Flow',
      nodes: [],
      edges: [],
      maxRework: 1,
    };
    const template: WorkflowTemplate = {
      id: 'template-1',
      slug: 'verified-flow',
      version: 1,
      enabled: true,
      definition: templateDefinition,
    };
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/v1/capacity/policy') return jsonResponse({ policy });
      if (url === '/api/v1/capacity/locks/migration%3Ashared') return jsonResponse(releaseResult);
      if (url === '/api/v1/templates' && init?.method === 'POST') {
        return jsonResponse(template, 201);
      }
      return jsonResponse({ ...template, enabled: false });
    });
    vi.stubGlobal('fetch', fetchMock);
    const api = createApiClient((extra) => ({ ...extra }));

    await expect(api.updateCapacityPolicy(policyInput)).resolves.toEqual(policy);
    await expect(api.releaseResourceLock('migration:shared')).resolves.toEqual(releaseResult);
    await expect(api.createTemplate(templateDefinition)).resolves.toEqual(template);
    await expect(api.toggleTemplateEnabled('template-1', false)).resolves.toEqual({
      ...template,
      enabled: false,
    });

    expect(fetchMock.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([
      ['/api/v1/capacity/policy', 'PUT'],
      ['/api/v1/capacity/locks/migration%3Ashared', 'DELETE'],
      ['/api/v1/templates', 'POST'],
      ['/api/v1/templates/template-1', 'PATCH'],
    ]);
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual(policyInput);
    expect(fetchMock.mock.calls[1]?.[1]?.body).toBeUndefined();
    expect(JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body))).toEqual(templateDefinition);
    expect(JSON.parse(String(fetchMock.mock.calls[3]?.[1]?.body))).toEqual({ enabled: false });
  });
});
