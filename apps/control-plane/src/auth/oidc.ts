import crypto from 'node:crypto';

export type EnterpriseRole = 'viewer' | 'operator' | 'approver' | 'org_admin';

export interface VerifiedIdentity {
  subject: string;
  orgId: string;
  roles: EnterpriseRole[];
  groups: string[];
}

export interface OidcVerifierConfig {
  issuer: string;
  audience: string;
  algorithm: 'RS256' | 'HS256';
  verificationKey: string; // PEM public key for RS256, shared secret for HS256
  groupRoleMap?: Record<string, EnterpriseRole[]>;
  nowSeconds?: () => number;
}

function base64UrlDecode(segment: string): Buffer {
  const padded = segment.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  return Buffer.from(padded + '='.repeat(padLen), 'base64');
}

export function verifyOidcBearerToken(
  token: string,
  config: OidcVerifierConfig,
): VerifiedIdentity {
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new Error('OIDC_TOKEN_INVALID: malformed JWT structure');
  }
  const [headerB64, payloadB64, sigB64] = parts as [string, string, string];
  const header = JSON.parse(base64UrlDecode(headerB64).toString('utf8')) as { alg?: string };
  if (header.alg !== config.algorithm) {
    throw new Error(`OIDC_TOKEN_INVALID: unexpected alg "${header.alg ?? 'none'}"`);
  }

  const signingInput = `${headerB64}.${payloadB64}`;
  const providedSig = base64UrlDecode(sigB64);

  if (config.algorithm === 'RS256') {
    const ok = crypto.verify(
      'RSA-SHA256',
      Buffer.from(signingInput, 'utf8'),
      config.verificationKey,
      providedSig,
    );
    if (!ok) {
      throw new Error('OIDC_TOKEN_INVALID: RS256 signature verification failed');
    }
  } else {
    const expectedSig = crypto
      .createHmac('sha256', config.verificationKey)
      .update(signingInput)
      .digest();
    if (
      expectedSig.length !== providedSig.length ||
      !crypto.timingSafeEqual(expectedSig, providedSig)
    ) {
      throw new Error('OIDC_TOKEN_INVALID: HS256 signature verification failed');
    }
  }

  const claims = JSON.parse(base64UrlDecode(payloadB64).toString('utf8')) as {
    iss?: string;
    aud?: string | string[];
    sub?: string;
    org_id?: string;
    groups?: string[];
    roles?: string[];
    exp?: number;
    nbf?: number;
  };

  const now = config.nowSeconds ? config.nowSeconds() : Math.floor(Date.now() / 1000);
  if (claims.iss !== config.issuer) {
    throw new Error('OIDC_TOKEN_INVALID: issuer mismatch');
  }
  const audList = Array.isArray(claims.aud) ? claims.aud : claims.aud ? [claims.aud] : [];
  if (!audList.includes(config.audience)) {
    throw new Error('OIDC_TOKEN_INVALID: audience mismatch');
  }
  if (typeof claims.exp !== 'number' || now >= claims.exp) {
    throw new Error('OIDC_TOKEN_INVALID: token expired');
  }
  if (typeof claims.nbf === 'number' && now < claims.nbf) {
    throw new Error('OIDC_TOKEN_INVALID: token not yet valid');
  }
  if (!claims.sub || !claims.org_id) {
    throw new Error('OIDC_TOKEN_INVALID: missing sub or org_id claim');
  }

  const groups = Array.isArray(claims.groups) ? claims.groups.map(String) : [];
  const roleSet = new Set<EnterpriseRole>();
  const validRoles: EnterpriseRole[] = ['viewer', 'operator', 'approver', 'org_admin'];

  for (const r of claims.roles ?? []) {
    if (validRoles.includes(r as EnterpriseRole)) {
      roleSet.add(r as EnterpriseRole);
    }
  }
  for (const g of groups) {
    for (const mapped of config.groupRoleMap?.[g] ?? []) {
      roleSet.add(mapped);
    }
  }
  if (roleSet.size === 0) {
    roleSet.add('viewer');
  }

  return {
    subject: claims.sub,
    orgId: claims.org_id,
    roles: [...roleSet],
    groups,
  };
}

export function hasRequiredRole(
  identity: VerifiedIdentity,
  required: EnterpriseRole,
): boolean {
  if (identity.roles.includes('org_admin')) return true;
  if (required === 'viewer') return identity.roles.length > 0;
  return identity.roles.includes(required);
}
