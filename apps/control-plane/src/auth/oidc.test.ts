import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { hasRequiredRole, verifyOidcBearerToken } from './oidc.js';

function signRs256Jwt(payload: Record<string, unknown>, privateKey: string): string {
  const b64u = (obj: unknown) =>
    Buffer.from(JSON.stringify(obj), 'utf8')
      .toString('base64')
      .replace(/=/g, '')
      .replace(/\+/g, '-')
      .replace(/\//g, '_');
  const header = b64u({ alg: 'RS256', typ: 'JWT' });
  const body = b64u(payload);
  const sig = crypto
    .sign('RSA-SHA256', Buffer.from(`${header}.${body}`, 'utf8'), privateKey)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
  return `${header}.${body}.${sig}`;
}

describe('007 Enterprise OIDC JWT verification & RBAC', () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  it('verifies valid RS256 OIDC JWT, maps corporate groups to RBAC roles, and rejects expired/bad-aud tokens', () => {
    const token = signRs256Jwt(
      {
        iss: 'https://sso.corp.internal',
        aud: 'aidevos-open',
        sub: 'alice@corp.internal',
        org_id: 'org-corp-1',
        groups: ['eng-leads'],
        exp: 2000,
      },
      privateKey,
    );

    const id = verifyOidcBearerToken(token, {
      issuer: 'https://sso.corp.internal',
      audience: 'aidevos-open',
      algorithm: 'RS256',
      verificationKey: publicKey,
      groupRoleMap: { 'eng-leads': ['operator', 'approver'] },
      nowSeconds: () => 1500,
    });
    expect(id).toMatchObject({
      subject: 'alice@corp.internal',
      orgId: 'org-corp-1',
    });
    expect(hasRequiredRole(id, 'approver')).toBe(true);
    expect(hasRequiredRole(id, 'org_admin')).toBe(false);

    // Expired token -> fail closed
    expect(() =>
      verifyOidcBearerToken(token, {
        issuer: 'https://sso.corp.internal',
        audience: 'aidevos-open',
        algorithm: 'RS256',
        verificationKey: publicKey,
        nowSeconds: () => 2500,
      }),
    ).toThrow(/token expired/);

    // Wrong audience -> fail closed
    expect(() =>
      verifyOidcBearerToken(token, {
        issuer: 'https://sso.corp.internal',
        audience: 'other-app',
        algorithm: 'RS256',
        verificationKey: publicKey,
        nowSeconds: () => 1500,
      }),
    ).toThrow(/audience mismatch/);
  });
});
