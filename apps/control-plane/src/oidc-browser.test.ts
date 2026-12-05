import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildControlPlaneApp, type OidcBrowserConfig } from './app.js';
import {
  AccountDisabledError,
  InMemoryAccountRepository,
  SESSION_COOKIE_NAME,
  createCodeChallenge,
  getSessionTokenFromCookieHeader,
  type AccountRepository,
} from './auth/accounts.js';

const OIDC_ISSUER = 'https://identity.example.test';
const OIDC_AUDIENCE = 'control-plane';
const OIDC_SECRET = ['local', 'test', 'signing', 'key'].join('-');
const temporaryRoots: string[] = [];

function temporaryRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-oidc-browser-'));
  temporaryRoots.push(root);
  return root;
}

function encodeSegment(value: string | Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

function signJwt(
  claims: Record<string, unknown>,
  secret = OIDC_SECRET,
): string {
  const header = encodeSegment({ alg: 'HS256', typ: 'JWT' });
  const payload = encodeSegment({
    iss: OIDC_ISSUER,
    aud: OIDC_AUDIENCE,
    exp: Math.floor(Date.now() / 1_000) + 300,
    nbf: Math.floor(Date.now() / 1_000) - 10,
    ...claims,
  });
  const signingInput = `${header}.${payload}`;
  const signature = crypto
    .createHmac('sha256', secret)
    .update(signingInput)
    .digest('base64url');
  return `${signingInput}.${signature}`;
}

function browserConfig(
  fetchImpl: typeof fetch,
  postLoginRedirectUrl = '/runs?from=oidc#complete',
): OidcBrowserConfig {
  return {
    authorizationEndpoint: `${OIDC_ISSUER}/authorize`,
    tokenEndpoint: `${OIDC_ISSUER}/token`,
    clientId: 'control-plane',
    clientSecret: 'client-secret',
    redirectUri: 'http://127.0.0.1/api/v1/auth/oidc/callback',
    scopes: ['openid', 'profile', 'email'],
    postLoginRedirectUrl,
    fetchImpl,
  };
}

function createOidcApp(options: {
  fetchImpl: typeof fetch;
  accountRepository?: AccountRepository;
  postLoginRedirectUrl?: string;
}) {
  return buildControlPlaneApp({
    authMode: 'oidc',
    accountRepository: options.accountRepository ?? new InMemoryAccountRepository(),
    objectStoreRoot: path.join(temporaryRoot(), 'objects'),
    oidcConfig: {
      issuer: OIDC_ISSUER,
      audience: OIDC_AUDIENCE,
      algorithm: 'HS256',
      verificationKey: OIDC_SECRET,
    },
    oidcBrowserConfig: browserConfig(
      options.fetchImpl,
      options.postLoginRedirectUrl,
    ),
    logger: false,
  });
}

async function startOidcLogin(
  app: ReturnType<typeof buildControlPlaneApp>,
): Promise<{
  state: string;
  codeChallenge: string;
  bindingCookie: string;
}> {
  const login = await app.inject({
    method: 'GET',
    url: '/api/v1/auth/oidc/login',
  });
  expect(login.statusCode).toBe(302);
  const authorizationUrl = new URL(login.headers.location as string);
  expect(authorizationUrl.searchParams.get('code_challenge_method')).toBe('S256');
  return {
    state: authorizationUrl.searchParams.get('state')!,
    codeChallenge: authorizationUrl.searchParams.get('code_challenge')!,
    bindingCookie: String(login.headers['set-cookie']).split(';')[0]!,
  };
}

function callbackUrl(state: string, code = 'authorization-code'): string {
  const query = new URLSearchParams({ state, code });
  return `/api/v1/auth/oidc/callback?${query.toString()}`;
}

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

describe('OIDC browser authorization code + PKCE flow', () => {
  it('reports browser configuration only with a token endpoint', async () => {
    const app = buildControlPlaneApp({
      authMode: 'oidc',
      objectStoreRoot: path.join(temporaryRoot(), 'objects'),
      oidcBrowserConfig: {
        authorizationEndpoint: OIDC_ISSUER + '/authorize',
        clientId: 'control-plane',
        redirectUri: 'http://127.0.0.1/api/v1/auth/oidc/callback',
      },
    });
    try {
      const status = await app.inject({ method: 'GET', url: '/api/v1/auth/status' });
      expect(status.json().oidc.browserConfigured).toBe(false);
    } finally {
      await app.close();
    }
  });
  it('requires the initiating browser cookie and preserves dual-role claims', async () => {
    const idToken = signJwt({
      sub: 'dual-role-subject',
      org_id: crypto.randomUUID(),
      roles: ['operator', 'approver'],
      email: 'dual-role@example.test',
      email_verified: true,
    });
    const app = createOidcApp({
      fetchImpl: async () => new Response(JSON.stringify({ id_token: idToken }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    });
    try {
      const login = await startOidcLogin(app);
      const wrongBrowser = await app.inject({
        method: 'GET',
        url: callbackUrl(login.state),
        headers: { cookie: login.bindingCookie.slice(0, -64) + '0'.repeat(64) },
      });
      expect(wrongBrowser.statusCode).toBe(400);
      const callback = await app.inject({
        method: 'GET',
        url: callbackUrl(login.state),
        headers: { cookie: login.bindingCookie },
      });
      expect(callback.statusCode).toBe(302);
      const cookies = ([] as string[]).concat(callback.headers['set-cookie'] as string | string[]);
      const sessionCookie = cookies.find((value) => value.startsWith(SESSION_COOKIE_NAME + '='));
      const token = getSessionTokenFromCookieHeader(sessionCookie);
      const me = await app.inject({
        method: 'GET',
        url: '/api/v1/auth/me',
        headers: { cookie: SESSION_COOKIE_NAME + '=' + token },
      });
      expect(me.json().identity).toMatchObject({
        subject: 'dual-role-subject',
        roles: ['operator', 'approver'],
      });
    } finally {
      await app.close();
    }
  });
  it('exchanges S256 PKCE, verifies id_token, provisions an account, and issues an HttpOnly session', async () => {
    const orgId = crypto.randomUUID();
    const idToken = signJwt({
      sub: 'enterprise-subject',
      org_id: orgId,
      roles: ['viewer', 'operator'],
      email: 'oidc-user@example.test',
      email_verified: true,
      name: 'OIDC User',
    });
    let tokenRequest: URLSearchParams | undefined;
    let fetchCount = 0;
    const fetchImpl: typeof fetch = async (input, init) => {
      fetchCount += 1;
      expect(String(input)).toBe(`${OIDC_ISSUER}/token`);
      expect(init?.method).toBe('POST');
      expect(new Headers(init?.headers).get('content-type')).toBe(
        'application/x-www-form-urlencoded',
      );
      tokenRequest = new URLSearchParams(String(init?.body));
      return new Response(JSON.stringify({ id_token: idToken }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };
    const app = createOidcApp({ fetchImpl });
    try {
      const login = await startOidcLogin(app);
      expect(login.codeChallenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
      const callback = await app.inject({
        method: 'GET',
        url: callbackUrl(login.state),
        headers: { cookie: login.bindingCookie },
      });

      expect(callback.statusCode).toBe(302);
      expect(callback.headers.location).toBe('/runs?from=oidc#complete');
      expect(tokenRequest?.get('grant_type')).toBe('authorization_code');
      expect(tokenRequest?.get('code')).toBe('authorization-code');
      expect(tokenRequest?.get('client_id')).toBe('control-plane');
      expect(tokenRequest?.get('client_secret')).toBe('client-secret');
      expect(createCodeChallenge(tokenRequest?.get('code_verifier') ?? '')).toBe(
        login.codeChallenge,
      );

      const sessionCookie = ([] as string[]).concat(callback.headers['set-cookie'] as string | string[])
        .find((value) => value.startsWith(SESSION_COOKIE_NAME + '='));
      const sessionToken = getSessionTokenFromCookieHeader(sessionCookie);
      expect(sessionToken).toBeTruthy();
      const setCookie = callback.headers['set-cookie'];
      expect(String(setCookie)).toContain('HttpOnly');
      expect(String(setCookie)).toContain('SameSite=Lax');

      const me = await app.inject({
        method: 'GET',
        url: '/api/v1/auth/me',
        headers: {
          cookie: `${SESSION_COOKIE_NAME}=${sessionToken}`,
        },
      });
      expect(me.statusCode).toBe(200);
      expect(me.json().identity.orgId).toBe(orgId);
      expect(me.json().identity.roles).toEqual(['viewer', 'operator']);

      const replay = await app.inject({
        method: 'GET',
        url: callbackUrl(login.state),
        headers: { cookie: login.bindingCookie },
      });
      expect(replay.statusCode).toBe(400);
      expect(replay.json().error).toBe('invalid_oidc_callback');
      expect(fetchCount).toBe(1);
    } finally {
      await app.close();
    }
  });

  it('rejects invalid signatures and missing org_id claims with 401', async () => {
    const invalidSignature = signJwt(
      {
        sub: 'invalid-signature',
        org_id: crypto.randomUUID(),
        email: 'invalid-signature@example.test',
      },
      'wrong-secret',
    );
    const missingOrgId = signJwt({
      sub: 'missing-org',
      email: 'missing-org@example.test',
    });
    const idTokens = [invalidSignature, missingOrgId];
    const fetchImpl: typeof fetch = async (_input, _init) => {
      const idToken = idTokens.shift();
      return new Response(JSON.stringify({ id_token: idToken }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };
    const app = createOidcApp({ fetchImpl });
    try {
      for (const idToken of [invalidSignature, missingOrgId]) {
        expect(idToken).toBeTruthy();
        const login = await startOidcLogin(app);
        const callback = await app.inject({
          method: 'GET',
          url: callbackUrl(login.state),
        headers: { cookie: login.bindingCookie },
        });
        expect(callback.statusCode).toBe(401);
        expect(callback.json().error).toBe('oidc_token_exchange_failed');
      }
    } finally {
      await app.close();
    }
  });

  it('fails closed on token endpoint HTTP errors', async () => {
    const fetchImpl: typeof fetch = async (_input, _init) => {
      return new Response(JSON.stringify({ error: 'temporarily_unavailable' }), {
        status: 503,
        headers: { 'content-type': 'application/json' },
      });
    };
    const app = createOidcApp({ fetchImpl });
    try {
      const login = await startOidcLogin(app);
      const callback = await app.inject({
        method: 'GET',
        url: callbackUrl(login.state),
        headers: { cookie: login.bindingCookie },
      });
      expect(callback.statusCode).toBe(401);
      expect(callback.json().error).toBe('oidc_token_exchange_failed');
    } finally {
      await app.close();
    }
  });

  it('returns 403 when the linked account is disabled', async () => {
    const idToken = signJwt({
      sub: 'disabled-subject',
      org_id: crypto.randomUUID(),
      email: 'disabled@example.test',
      roles: ['viewer'],
    });
    const fetchImpl: typeof fetch = async (_input, _init) => {
      return new Response(JSON.stringify({ id_token: idToken }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };
    const accountRepository = new InMemoryAccountRepository();
    vi.spyOn(accountRepository, 'provisionOidcUser').mockRejectedValue(
      new AccountDisabledError(),
    );
    const app = createOidcApp({ fetchImpl, accountRepository });
    try {
      const login = await startOidcLogin(app);
      const callback = await app.inject({
        method: 'GET',
        url: callbackUrl(login.state),
        headers: { cookie: login.bindingCookie },
      });
      expect(callback.statusCode).toBe(403);
      expect(callback.json().error).toBe('oidc_user_disabled');
    } finally {
      await app.close();
    }
  });

  it('sanitizes external post-login redirects to the application root', async () => {
    const idToken = signJwt({
      sub: 'redirect-subject',
      org_id: crypto.randomUUID(),
      email: 'redirect@example.test',
    });
    const fetchImpl: typeof fetch = async (_input, _init) => {
      return new Response(JSON.stringify({ id_token: idToken }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };
    const app = createOidcApp({
      fetchImpl,
      postLoginRedirectUrl: 'https://attacker.example/pwn',
    });
    try {
      const login = await startOidcLogin(app);
      const callback = await app.inject({
        method: 'GET',
        url: callbackUrl(login.state),
        headers: { cookie: login.bindingCookie },
      });
      expect(callback.statusCode).toBe(302);
      expect(callback.headers.location).toBe('/');
    } finally {
      await app.close();
    }
  });
});
