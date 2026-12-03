import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApiClient } from './lib/api';
import { resolveAuthGateMode } from './lib/auth';
import type { AccountRole, AuthStatusInfo } from './lib/types';

function authStatus(
  authMode: AuthStatusInfo['authMode'],
  setupRequired = false,
): AuthStatusInfo {
  return {
    authMode,
    setupRequired,
    authenticated: false,
    oidc: {
      verifierConfigured: authMode === 'oidc',
      browserConfigured: authMode === 'oidc',
    },
  };
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function emptyResponse(status: number): Response {
  return new Response(null, { status });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('authentication gate mode resolution', () => {
  it('routes first-run and established local modes to their distinct screens', () => {
    expect(resolveAuthGateMode(authStatus('local', true), 'local')).toBe('setup');
    expect(resolveAuthGateMode(authStatus('local', false), 'local')).toBe('local_login');
  });

  it('keeps OIDC on the corporate SSO screen regardless of setup state', () => {
    expect(resolveAuthGateMode(authStatus('oidc', true), 'oidc')).toBe('oidc_login');
    expect(resolveAuthGateMode(authStatus('oidc', false), 'oidc')).toBe('oidc_login');
  });
});

describe('account session API requests', () => {
  it('uses same-origin credentials for auth status and account session mutations', async () => {
    const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
      if (url === '/api/v1/auth/status') {
        return jsonResponse(authStatus('local', true));
      }
      if (url === '/api/v1/auth/me') {
        return jsonResponse({ authMode: 'local', identity: null });
      }
      if (url === '/api/v1/auth/switch-org') {
        return jsonResponse({
          identity: { subject: 'owner@example.test', orgId: 'org-2', roles: ['org_admin'] },
          membership: { orgId: 'org-2', userId: 'user-1', role: 'owner' },
        });
      }
      return jsonResponse({
        authMode: 'local',
        user: { id: 'user-1' },
        membership: { orgId: 'org-1', userId: 'user-1', role: 'owner' },
        identity: { subject: 'owner@example.test', orgId: 'org-1', roles: ['org_admin'] },
        ok: true,
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    const api = createApiClient((extra) => ({ ...extra }));

    await api.getAuthStatus();
    await api.getAuthMe();
    await api.setupLocalAdmin({
      displayName: 'Owner',
      email: 'owner@example.test',
      password: 'maintainer-correct-password',
      orgSlug: 'platform',
    });
    await api.loginLocal({
      email: 'owner@example.test',
      password: 'maintainer-correct-password',
    });
    await api.logoutSession();
    await api.switchOrg('org-2');

    expect(fetchMock).toHaveBeenCalledTimes(6);
    for (const call of fetchMock.mock.calls) {
      expect(call[1]?.credentials).toBe('same-origin');
    }

    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/v1/auth/status');
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe('GET');
    expect(fetchMock.mock.calls[1]?.[0]).toBe('/api/v1/auth/me');
    expect(fetchMock.mock.calls[1]?.[1]?.method).toBe('GET');

    expect(fetchMock.mock.calls[2]?.[0]).toBe('/api/v1/auth/setup');
    expect(fetchMock.mock.calls[2]?.[1]?.method).toBe('POST');
    expect(JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body))).toEqual({
      displayName: 'Owner',
      email: 'owner@example.test',
      password: 'maintainer-correct-password',
      orgSlug: 'platform',
    });

    expect(fetchMock.mock.calls[3]?.[0]).toBe('/api/v1/auth/login');
    expect(fetchMock.mock.calls[3]?.[1]?.method).toBe('POST');
    expect(JSON.parse(String(fetchMock.mock.calls[3]?.[1]?.body))).toEqual({
      email: 'owner@example.test',
      password: 'maintainer-correct-password',
    });

    expect(fetchMock.mock.calls[4]?.[0]).toBe('/api/v1/auth/logout');
    expect(fetchMock.mock.calls[4]?.[1]?.method).toBe('POST');
    expect(JSON.parse(String(fetchMock.mock.calls[4]?.[1]?.body))).toEqual({});

    expect(fetchMock.mock.calls[5]?.[0]).toBe('/api/v1/auth/switch-org');
    expect(fetchMock.mock.calls[5]?.[1]?.method).toBe('POST');
    expect(JSON.parse(String(fetchMock.mock.calls[5]?.[1]?.body))).toEqual({ orgId: 'org-2' });
  });
});

describe('personal access token API requests', () => {
  it('lists, creates, and revokes tokens with exact routes and bodies', async () => {
    const tokenSummary = {
      orgId: 'org-1',
      id: 'token-1',
      userId: 'user-1',
      name: 'CI read-only',
      role: 'viewer',
      expiresAt: null,
      revokedAt: null,
      createdAt: '2026-12-03T00:00:00.000Z',
      lastUsedAt: null,
    };
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        return jsonResponse({
          token: 'aid_pat_0123456789abcdef0123456789abcdef',
          apiToken: tokenSummary,
          warning: 'This token is shown only once.',
        }, 201);
      }
      if (init?.method === 'DELETE') {
        return jsonResponse({ revoked: true });
      }
      return jsonResponse({ tokens: [tokenSummary] });
    });
    vi.stubGlobal('fetch', fetchMock);
    const api = createApiClient((extra) => ({ ...extra }));

    await expect(api.listApiTokens()).resolves.toEqual([tokenSummary]);
    await api.createApiToken({
      name: 'CI read-only',
      role: 'viewer',
      expiresAt: '2027-01-01T00:00:00.000Z',
    });
    await api.revokeApiToken('token-1');

    expect(fetchMock).toHaveBeenCalledTimes(3);
    for (const call of fetchMock.mock.calls) {
      expect(call[1]?.credentials).toBe('same-origin');
    }

    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/v1/auth/tokens');
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe('GET');
    expect(fetchMock.mock.calls[1]?.[0]).toBe('/api/v1/auth/tokens');
    expect(fetchMock.mock.calls[1]?.[1]?.method).toBe('POST');
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toEqual({
      name: 'CI read-only',
      role: 'viewer',
      expiresAt: '2027-01-01T00:00:00.000Z',
    });
    expect(fetchMock.mock.calls[2]?.[0]).toBe('/api/v1/auth/tokens/token-1');
    expect(fetchMock.mock.calls[2]?.[1]?.method).toBe('DELETE');
    expect(fetchMock.mock.calls[2]?.[1]?.body).toBeUndefined();
  });
});

describe('organization member API requests', () => {
  it('lists, adds, updates, and removes members with exact RBAC payloads', async () => {
    const membership = {
      orgId: 'org-1',
      userId: 'user-2',
      role: 'maintainer' as AccountRole,
      createdAt: '2026-12-03T00:00:00.000Z',
      updatedAt: '2026-12-03T00:00:00.000Z',
    };
    const member = {
      ...membership,
      user: {
        id: 'user-2',
        email: 'maintainer@example.test',
        displayName: 'Maintainer',
        status: 'active',
        createdAt: '2026-12-03T00:00:00.000Z',
        updatedAt: '2026-12-03T00:00:00.000Z',
      },
    };
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'GET') {
        return jsonResponse({ members: [member] });
      }
      if (init?.method === 'POST') {
        return jsonResponse({ user: member.user, membership }, 201);
      }
      if (init?.method === 'PATCH') {
        return jsonResponse({ membership });
      }
      return emptyResponse(204);
    });
    vi.stubGlobal('fetch', fetchMock);
    const api = createApiClient((extra) => ({ ...extra }));

    await expect(api.listOrgMembers()).resolves.toEqual([member]);
    await api.addOrgMember({
      email: 'maintainer@example.test',
      displayName: 'Maintainer',
      password: 'maintainer-correct-password',
      role: 'maintainer',
    });
    await api.updateOrgMemberRole('user-2', 'maintainer');
    await api.removeOrgMember('user-2');

    expect(fetchMock).toHaveBeenCalledTimes(4);
    for (const call of fetchMock.mock.calls) {
      expect(call[1]?.credentials).toBe('same-origin');
    }

    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/v1/org/members');
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe('GET');
    expect(fetchMock.mock.calls[1]?.[0]).toBe('/api/v1/org/members');
    expect(fetchMock.mock.calls[1]?.[1]?.method).toBe('POST');
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toEqual({
      email: 'maintainer@example.test',
      displayName: 'Maintainer',
      password: 'maintainer-correct-password',
      role: 'maintainer',
    });
    expect(fetchMock.mock.calls[2]?.[0]).toBe('/api/v1/org/members/user-2');
    expect(fetchMock.mock.calls[2]?.[1]?.method).toBe('PATCH');
    expect(JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body))).toEqual({
      role: 'maintainer',
    });
    expect(fetchMock.mock.calls[3]?.[0]).toBe('/api/v1/org/members/user-2');
    expect(fetchMock.mock.calls[3]?.[1]?.method).toBe('DELETE');
    expect(fetchMock.mock.calls[3]?.[1]?.body).toBeUndefined();
  });
});
