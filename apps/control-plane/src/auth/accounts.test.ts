import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Pool } from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildControlPlaneApp } from '../app.js';
import {
  AccountDisabledError,
  InMemoryAccountRepository,
  OidcEmailUnverifiedError,
  OidcStateStore,
  PERSONAL_ACCESS_TOKEN_PATTERN,
  SESSION_COOKIE_NAME,
  createOidcStateStorage,
  generatePersonalAccessToken,
  getSessionTokenFromCookieHeader,
  hashPassword,
  hashPersonalAccessToken,
  mapAccountRoleToEnterpriseRole,
  serializeSessionCookie,
  verifyPassword,
} from './accounts.js';

const temporaryRoots: string[] = [];

function temporaryRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-accounts-'));
  temporaryRoots.push(root);
  return root;
}

function localApp() {
  return buildControlPlaneApp({
    authMode: 'local',
    accountRepository: new InMemoryAccountRepository(),
    objectStoreRoot: path.join(temporaryRoot(), 'objects'),
    logger: false,
  });
}

async function setupOwner(
  app: ReturnType<typeof buildControlPlaneApp>,
): Promise<{ cookie: string; userId: string }> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/setup',
    payload: {
      email: 'owner@example.test',
      displayName: 'Test Owner',
      password: 'correct-horse-battery-staple',
    },
  });
  expect(response.statusCode).toBe(201);
  const setCookie = response.headers['set-cookie'];
  const cookieValue = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  const cookie = getSessionTokenFromCookieHeader(cookieValue);
  expect(cookie).toBeTruthy();
  return {
    cookie: `${SESSION_COOKIE_NAME}=${cookie}`,
    userId: response.json().user.id,
  };
}

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

describe('account authentication primitives', () => {
  it('uses salted scrypt passwords, SHA-256 PAT digests, and secure cookie attributes', () => {
    const firstHash = hashPassword('correct-horse-battery-staple');
    const secondHash = hashPassword('correct-horse-battery-staple');
    expect(firstHash).not.toBe(secondHash);
    expect(firstHash).not.toContain('correct-horse-battery-staple');
    expect(verifyPassword('correct-horse-battery-staple', firstHash)).toBe(true);
    expect(verifyPassword('incorrect-password', firstHash)).toBe(false);

    const generated = generatePersonalAccessToken();
    expect(generated.token).toMatch(PERSONAL_ACCESS_TOKEN_PATTERN);
    expect(generated.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(generated.tokenHash).toBe(hashPersonalAccessToken(generated.token));
    expect(generated.tokenHash).not.toContain(generated.token);

    const cookie = serializeSessionCookie('opaque-session', {
      expiresAt: new Date('2030-01-01T00:00:00.000Z'),
    });
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    expect(getSessionTokenFromCookieHeader(cookie)).toBe('opaque-session');
  });

  it('maps account RBAC roles to enterprise authorization roles', () => {
    expect(mapAccountRoleToEnterpriseRole('owner')).toBe('org_admin');
    expect(mapAccountRoleToEnterpriseRole('maintainer')).toBe('operator');
    expect(mapAccountRoleToEnterpriseRole('reviewer')).toBe('approver');
    expect(mapAccountRoleToEnterpriseRole('viewer')).toBe('viewer');
  });

  it('bounds and consumes PKCE state exactly once', () => {
    const store = new OidcStateStore(2, 60_000);
    const first = store.create('a'.repeat(43));
    store.create('b'.repeat(43));
    store.create('c'.repeat(43));
    expect(store.size).toBe(2);
    expect(store.consume(first.state)).toBeNull();
  });

  it('provides asynchronous memory and PostgreSQL PKCE state storage', async () => {
    const memoryStorage = createOidcStateStorage();
    const memoryState = await memoryStorage.create('a'.repeat(43));
    await expect(memoryStorage.consume(memoryState.state)).resolves.toEqual(memoryState);
    await expect(memoryStorage.consume(memoryState.state)).resolves.toBeNull();

    const query = vi.fn(async (text: string, values: unknown[]) => {
      if (text.startsWith('INSERT INTO oidc_pkce_states')) {
        return {
          rows: [
            {
              state: values[0],
              code_verifier: values[1],
              created_at: new Date('2026-01-01T00:00:00.000Z'),
              expires_at: new Date('2026-01-01T00:10:00.000Z'),
            },
          ],
        };
      }
      return { rows: [] };
    });
    const pool = { query } as unknown as Pool;
    const postgresStorage = createOidcStateStorage(pool);
    const postgresState = await postgresStorage.create('b'.repeat(43));
    expect(postgresState.state).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('DELETE FROM oidc_pkce_states WHERE expires_at <= now()'),
    );

    query.mockImplementation(async (text: string) => {
      if (text.includes('RETURNING state, code_verifier, browser_binding_hash, created_at, expires_at')) {
        return {
          rows: [
            {
              state: postgresState.state,
              code_verifier: postgresState.codeVerifier,
              created_at: new Date(postgresState.createdAt),
              expires_at: new Date(postgresState.expiresAt),
            },
          ],
        };
      }
      return { rows: [] };
    });
    await expect(postgresStorage.consume(postgresState.state)).resolves.toEqual(postgresState);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('AND (browser_binding_hash IS NULL OR browser_binding_hash = $2)'),
      [postgresState.state, null],
    );
  });
});

describe('OIDC account provisioning', () => {
  it('requires verified email before attaching a new identity to an existing account', async () => {
    const repository = new InMemoryAccountRepository();
    const orgId = '11111111-1111-4111-8111-111111111111';
    const local = await repository.createMember({
      orgId,
      email: 'existing@example.test',
      displayName: 'Existing',
      role: 'viewer',
    });
    const input = {
      provider: 'https://issuer.example.test',
      subject: 'new-subject',
      email: 'existing@example.test',
      displayName: 'Existing',
      orgId,
      role: 'maintainer' as const,
    };
    await expect(repository.provisionOidcUser(input)).rejects.toBeInstanceOf(OidcEmailUnverifiedError);
    expect(await repository.findOidcSubject(local.user.id, input.provider)).toBeNull();
    const linked = await repository.provisionOidcUser({ ...input, role: 'maintainer', emailVerified: true });
    expect(linked.user.id).toBe(local.user.id);
  });
  it('links identities by subject or email and upserts verified organization membership', async () => {
    const repository = new InMemoryAccountRepository();
    const orgId = '11111111-1111-4111-8111-111111111111';
    const first = await repository.provisionOidcUser({
      provider: 'oidc',
      subject: 'subject-1',
      email: 'federated@example.test',
      displayName: 'Federated User',
      orgId,
      role: 'maintainer',
    });
    expect(first.user.passwordHash).toBeNull();
    expect(first.membership).toMatchObject({ orgId, role: 'maintainer' });

    const updated = await repository.provisionOidcUser({
      provider: 'oidc',
      subject: 'subject-1',
      email: 'federated@example.test',
      displayName: 'Federated User',
      orgId,
      role: 'reviewer',
    });
    expect(updated.user.id).toBe(first.user.id);
    expect(updated.membership.role).toBe('reviewer');

    const local = await repository.createMember({
      orgId,
      email: 'linked@example.test',
      displayName: 'Linked User',
      passwordHash: null,
      role: 'viewer',
    });
    const linked = await repository.provisionOidcUser({
      provider: 'enterprise',
      subject: 'subject-2',
      emailVerified: true,
      email: 'linked@example.test',
      displayName: 'Linked User',
      orgId,
      role: 'maintainer',
    });
    expect(linked.user.id).toBe(local.user.id);
    expect(linked.membership.role).toBe('maintainer');
  });

  it('rejects disabled linked users fail-closed', async () => {
    const repository = new InMemoryAccountRepository();
    const orgId = '22222222-2222-4222-8222-222222222222';
    const provisioned = await repository.provisionOidcUser({
      provider: 'oidc',
      subject: 'disabled-subject',
      email: 'disabled@example.test',
      displayName: 'Disabled User',
      orgId,
      role: 'viewer',
    });
    const users = Reflect.get(repository, 'users') as Map<string, { status: 'active' | 'disabled' }>;
    users.get(provisioned.user.id)!.status = 'disabled';

    await expect(
      repository.provisionOidcUser({
        provider: 'oidc',
        subject: 'disabled-subject',
        email: 'disabled@example.test',
        displayName: 'Disabled User',
        orgId,
        role: 'owner',
      }),
    ).rejects.toBeInstanceOf(AccountDisabledError);
  });
});

describe('local account API', () => {
  it('bootstraps once, logs in with an HttpOnly cookie, and revokes sessions on logout', async () => {
    const app = localApp();
    try {
      const created = await setupOwner(app);
      const me = await app.inject({
        method: 'GET',
        url: '/api/v1/auth/me',
        headers: { cookie: created.cookie },
      });
      expect(me.statusCode).toBe(200);
      expect(me.json().identity.roles).toEqual(['org_admin']);
      expect(me.json().authMethod).toBe('session');

      const repeatSetup = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/setup',
        payload: {
          email: 'second@example.test',
          displayName: 'Second Owner',
          password: 'another-correct-password',
        },
      });
      expect(repeatSetup.statusCode).toBe(409);

      const logout = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/logout',
        headers: { cookie: created.cookie },
      });
      expect(logout.statusCode).toBe(200);
      expect(logout.headers['set-cookie']).toContain('Expires=Thu, 01 Jan 1970 00:00:00 GMT');

      const revoked = await app.inject({
        method: 'GET',
        url: '/api/v1/auth/me',
        headers: { cookie: created.cookie },
      });
      expect(revoked.statusCode).toBe(401);

      const login = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: {
          email: 'owner@example.test',
          password: 'correct-horse-battery-staple',
        },
      });
      expect(login.statusCode).toBe(200);
      const loginCookie = getSessionTokenFromCookieHeader(login.headers['set-cookie']);
      expect(loginCookie).toBeTruthy();
      expect(loginCookie).not.toBe(getSessionTokenFromCookieHeader(created.cookie));
    } finally {
      await app.close();
    }
  });

  it('reveals a PAT once, authenticates with Bearer auth, and rejects revoked PATs', async () => {
    const app = localApp();
    try {
      const owner = await setupOwner(app);
      const created = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/tokens',
        headers: { cookie: owner.cookie },
        payload: { name: 'automation', role: 'maintainer' },
      });
      expect(created.statusCode).toBe(201);
      const token = created.json().token as string;
      expect(token).toMatch(PERSONAL_ACCESS_TOKEN_PATTERN);
      expect(JSON.stringify(created.json())).not.toContain(hashPersonalAccessToken(token));

      const listed = await app.inject({
        method: 'GET',
        url: '/api/v1/auth/tokens',
        headers: { cookie: owner.cookie },
      });
      expect(listed.statusCode).toBe(200);
      expect(listed.json().tokens[0].name).toBe('automation');
      expect(JSON.stringify(listed.json())).not.toContain(hashPersonalAccessToken(token));

      const patMe = await app.inject({
        method: 'GET',
        url: '/api/v1/auth/me',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(patMe.statusCode).toBe(200);
      expect(patMe.json().identity.roles).toEqual(['operator']);

      const revoked = await app.inject({
        method: 'DELETE',
        url: `/api/v1/auth/tokens/${created.json().apiToken.id}`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(revoked.statusCode).toBe(200);

      const rejected = await app.inject({
        method: 'GET',
        url: '/api/v1/auth/me',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(rejected.statusCode).toBe(401);
    } finally {
      await app.close();
    }
  });

  it('enforces member RBAC and preserves the final organization owner', async () => {
    const app = localApp();
    try {
      const owner = await setupOwner(app);
      const memberResponse = await app.inject({
        method: 'POST',
        url: '/api/v1/org/members',
        headers: { cookie: owner.cookie },
        payload: {
          email: 'maintainer@example.test',
          displayName: 'Maintainer',
          password: 'maintainer-correct-password',
          role: 'maintainer',
        },
      });
      expect(memberResponse.statusCode).toBe(201);
      const memberId = memberResponse.json().user.id;

      const memberLogin = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: {
          email: 'maintainer@example.test',
          password: 'maintainer-correct-password',
        },
      });
      const memberCookieValue = getSessionTokenFromCookieHeader(memberLogin.headers['set-cookie']);
      const memberCookie = `${SESSION_COOKIE_NAME}=${memberCookieValue}`;

      const forbiddenToken = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/tokens',
        headers: { cookie: memberCookie },
        payload: { name: 'overprivileged', role: 'owner' },
      });
      expect(forbiddenToken.statusCode).toBe(403);

      const forbiddenMembers = await app.inject({
        method: 'POST',
        url: '/api/v1/org/members',
        headers: { cookie: memberCookie },
        payload: {
          email: 'viewer@example.test',
          displayName: 'Viewer',
          password: 'viewer-correct-password',
          role: 'viewer',
        },
      });
      expect(forbiddenMembers.statusCode).toBe(403);

      const demoteLastOwner = await app.inject({
        method: 'PATCH',
        url: `/api/v1/org/members/${owner.userId}`,
        headers: { cookie: owner.cookie },
        payload: { role: 'viewer' },
      });
      expect(demoteLastOwner.statusCode).toBe(409);
      expect(demoteLastOwner.json().error).toBe('last_owner');

      const removeLastOwner = await app.inject({
        method: 'DELETE',
        url: `/api/v1/org/members/${owner.userId}`,
        headers: { cookie: owner.cookie },
      });
      expect(removeLastOwner.statusCode).toBe(409);

      const removeMember = await app.inject({
        method: 'DELETE',
        url: `/api/v1/org/members/${memberId}`,
        headers: { cookie: owner.cookie },
      });
      expect(removeMember.statusCode).toBe(204);
    } finally {
      await app.close();
    }
  });
});

describe('OIDC and production auth guards', () => {
  it('fails closed without a Bearer token and creates a PKCE login redirect', async () => {
    const app = buildControlPlaneApp({
      authMode: 'oidc',
      objectStoreRoot: path.join(temporaryRoot(), 'objects'),
      oidcBrowserConfig: {
        authorizationEndpoint: 'https://identity.example.test/authorize',
        tokenEndpoint: 'https://identity.example.test/token',
        clientId: 'control-plane',
        redirectUri: 'http://127.0.0.1/api/v1/auth/oidc/callback',
      },
    });
    try {
      const unauthenticated = await app.inject({
        method: 'GET',
        url: '/api/v1/forges',
      });
      expect(unauthenticated.statusCode).toBe(401);

      const login = await app.inject({
        method: 'GET',
        url: '/api/v1/auth/oidc/login',
      });
      expect(login.statusCode).toBe(302);
      const redirect = new URL(login.headers.location as string);
      expect(redirect.origin + redirect.pathname).toBe('https://identity.example.test/authorize');
      expect(redirect.searchParams.get('response_type')).toBe('code');
      expect(redirect.searchParams.get('code_challenge_method')).toBe('S256');
      expect(redirect.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
      const state = redirect.searchParams.get('state')!;

      const callback = await app.inject({
        method: 'GET',
        url: `/api/v1/auth/oidc/callback?state=${encodeURIComponent(state)}&code=authorization-code`,
        headers: { cookie: String(login.headers['set-cookie']).split(';')[0]! },
      });
      expect(callback.statusCode).toBe(501);
      expect(callback.json().error).toBe('oidc_token_exchange_not_configured');

      const replay = await app.inject({
        method: 'GET',
        url: `/api/v1/auth/oidc/callback?state=${encodeURIComponent(state)}&code=authorization-code`,
      });
      expect(replay.statusCode).toBe(400);
    } finally {
      await app.close();
    }
  });

  it('refuses insecure dev mode in production unless explicitly overridden', () => {
    const previousNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      expect(() =>
        buildControlPlaneApp({
          authMode: 'dev',
          objectStoreRoot: path.join(temporaryRoot(), 'objects'),
        }),
      ).toThrow(/not allowed when NODE_ENV=production/);

      const app = buildControlPlaneApp({
        authMode: 'dev',
        allowInsecureDevInProd: true,
        objectStoreRoot: path.join(temporaryRoot(), 'objects'),
      });
      return app.close();
    } finally {
      if (previousNodeEnv === undefined) {
        delete process.env.NODE_ENV;
      } else {
        process.env.NODE_ENV = previousNodeEnv;
      }
    }
  });
});
