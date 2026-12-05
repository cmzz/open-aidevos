import crypto from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { withOrgTransaction } from '@aidevos-open/db';
import type { EnterpriseRole } from './oidc.js';

export type AccountRole = 'owner' | 'maintainer' | 'reviewer' | 'viewer';

export const SESSION_COOKIE_NAME = 'aidevos_session';
export const PERSONAL_ACCESS_TOKEN_PREFIX = 'aid_pat_';
export const PERSONAL_ACCESS_TOKEN_PATTERN = /^aid_pat_[0-9a-f]{32}$/;

export interface UserAccount {
  id: string;
  email: string;
  displayName: string;
  passwordHash: string | null;
  status: 'active' | 'disabled';
  createdAt: string;
  updatedAt: string;
}

export interface AccountMembership {
  orgId: string;
  userId: string;
  role: AccountRole;
  createdAt: string;
  updatedAt: string;
}

export interface AccountSession {
  id: string;
  userId: string;
  activeOrgId: string | null;
  tokenHash: string;
  expiresAt: string;
  revokedAt: string | null;
  createdAt: string;
  lastSeenAt: string;
}

export interface SessionWithUser {
  session: AccountSession;
  user: UserAccount;
}

export interface ApiTokenRecord {
  orgId: string;
  id: string;
  userId: string;
  name: string;
  tokenHash: string;
  role: AccountRole;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface ApiTokenLookup {
  token: ApiTokenRecord;
  user: UserAccount;
}

export interface SetupAccountInput {
  orgId: string;
  orgSlug?: string;
  email: string;
  displayName: string;
  password: string;
}

export interface SetupAccountResult {
  user: UserAccount;
  membership: AccountMembership;
}

export interface CreateSessionInput {
  userId: string;
  activeOrgId: string;
  tokenHash: string;
  expiresAt: string;
}

export interface CreateApiTokenInput {
  orgId: string;
  userId: string;
  name: string;
  tokenHash: string;
  role: AccountRole;
  expiresAt?: string | null;
}

export interface CreateMemberInput {
  orgId: string;
  role: AccountRole;
  userId?: string;
  email?: string;
  displayName?: string;
  passwordHash?: string | null;
}

export interface UpdateMemberInput {
  orgId: string;
  userId: string;
  role: AccountRole;
}

export interface ProvisionOidcUserInput {
  provider: string;
  subject: string;
  emailVerified?: boolean;
  email: string;
  displayName: string;
  orgId: string;
  role: AccountRole;
}

export interface ProvisionOidcUserResult {
  user: UserAccount;
  membership: AccountMembership;
}

export interface AccountRepository {
  isInitialized(): Promise<boolean>;
  setup(input: SetupAccountInput): Promise<SetupAccountResult>;
  findUserByEmail(email: string): Promise<UserAccount | null>;
  findUserById(userId: string): Promise<UserAccount | null>;
  createSession(input: CreateSessionInput): Promise<AccountSession>;
  findSessionByTokenHash(tokenHash: string): Promise<SessionWithUser | null>;
  touchSession(sessionId: string): Promise<void>;
  revokeSession(sessionId: string): Promise<void>;
  switchSessionOrg(sessionId: string, userId: string, orgId: string): Promise<void>;
  createApiToken(input: CreateApiTokenInput): Promise<ApiTokenRecord>;
  listApiTokens(orgId: string, userId: string): Promise<ApiTokenRecord[]>;
  findApiTokenByHash(tokenHash: string): Promise<ApiTokenLookup | null>;
  markApiTokenUsed(orgId: string, tokenId: string): Promise<void>;
  revokeApiToken(orgId: string, tokenId: string, userId: string): Promise<boolean>;
  listMembers(orgId: string): Promise<AccountMembership[]>;
  getMember(orgId: string, userId: string): Promise<AccountMembership | null>;
  listUserMemberships(userId: string): Promise<AccountMembership[]>;
  createMember(input: CreateMemberInput): Promise<{ user: UserAccount; membership: AccountMembership }>;
  provisionOidcUser(input: ProvisionOidcUserInput): Promise<ProvisionOidcUserResult>;
  findOidcSubject(userId: string, provider: string): Promise<string | null>;
  updateMember(input: UpdateMemberInput): Promise<AccountMembership>;
  deleteMember(orgId: string, userId: string): Promise<void>;
}

export class AccountConflictError extends Error {
  readonly code = 'account_conflict';

  constructor(message: string) {
    super(message);
    this.name = 'AccountConflictError';
  }
}

export class AccountNotFoundError extends Error {
  readonly code = 'account_not_found';

  constructor(message = 'Account record was not found') {
    super(message);
    this.name = 'AccountNotFoundError';
  }
}

export class AccountDisabledError extends Error {
  readonly code = 'account_disabled';

  constructor(message = 'Account is disabled') {
    super(message);
    this.name = 'AccountDisabledError';
  }
}

export class OidcEmailUnverifiedError extends Error {
  readonly code = 'oidc_email_unverified';
  constructor() {
    super('Verified email is required to link an existing account');
  }
}

export class LastOwnerError extends Error {
  readonly code = 'last_owner';

  constructor(message = 'An organization must retain at least one owner') {
    super(message);
    this.name = 'LastOwnerError';
  }
}

export function mapAccountRoleToEnterpriseRole(role: AccountRole): EnterpriseRole {
  switch (role) {
    case 'owner':
      return 'org_admin';
    case 'maintainer':
      return 'operator';
    case 'reviewer':
      return 'approver';
    case 'viewer':
      return 'viewer';
  }
}

export function mapEnterpriseRoleToAccountRole(role: EnterpriseRole): AccountRole {
  switch (role) {
    case 'org_admin':
      return 'owner';
    case 'operator':
      return 'maintainer';
    case 'approver':
      return 'reviewer';
    case 'viewer':
      return 'viewer';
  }
}

export const mapAccountRole = mapAccountRoleToEnterpriseRole;

export function hashPassword(password: string): string {
  assertPassword(password);
  const salt = crypto.randomBytes(16);
  const keyLength = 64;
  const cost = 16_384;
  const blockSize = 8;
  const parallelization = 1;
  const digest = crypto.scryptSync(password.normalize('NFKC'), salt, keyLength, {
    N: cost,
    r: blockSize,
    p: parallelization,
    maxmem: 64 * 1024 * 1024,
  });
  return [
    'scrypt',
    `N=${cost},r=${blockSize},p=${parallelization}`,
    salt.toString('base64url'),
    digest.toString('base64url'),
  ].join('$');
}

export function verifyPassword(password: string, encodedHash: string): boolean {
  try {
    assertPassword(password);
    const parts = encodedHash.split('$');
    if (parts.length !== 4 || parts[0] !== 'scrypt') {
      return false;
    }
    const parameters = parseScryptParameters(parts[1] ?? '');
    const salt = Buffer.from(parts[2] ?? '', 'base64url');
    const expected = Buffer.from(parts[3] ?? '', 'base64url');
    if (salt.length === 0 || expected.length === 0) {
      return false;
    }
    const actual = crypto.scryptSync(password.normalize('NFKC'), salt, expected.length, {
      ...parameters,
      maxmem: 64 * 1024 * 1024,
    });
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export function generatePersonalAccessToken(): {
  token: string;
  tokenHash: string;
} {
  const token = `${PERSONAL_ACCESS_TOKEN_PREFIX}${crypto.randomBytes(16).toString('hex')}`;
  return {
    token,
    tokenHash: hashPersonalAccessToken(token),
  };
}

export function hashPersonalAccessToken(token: string): string {
  if (!PERSONAL_ACCESS_TOKEN_PATTERN.test(token)) {
    throw new Error('Invalid personal access token format');
  }
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

export function generateSessionToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

export function parseCookies(cookieHeader?: string | string[]): Record<string, string> {
  const source = Array.isArray(cookieHeader) ? cookieHeader.join('; ') : cookieHeader ?? '';
  const cookies: Record<string, string> = {};
  for (const part of source.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0) {
      continue;
    }
    const name = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (name) {
      cookies[name] = decodeURIComponent(value);
    }
  }
  return cookies;
}

export function getSessionTokenFromCookieHeader(
  cookieHeader?: string | string[],
): string | null {
  return parseCookies(cookieHeader)[SESSION_COOKIE_NAME] ?? null;
}

export function serializeSessionCookie(
  token: string,
  options: {
    expiresAt?: Date | string;
    secure?: boolean;
    path?: string;
  } = {},
): string {
  const expiresAt =
    options.expiresAt instanceof Date
      ? options.expiresAt
      : options.expiresAt
        ? new Date(options.expiresAt)
        : undefined;
  const attributes = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    `Path=${options.path ?? '/'}`,
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (expiresAt && !Number.isNaN(expiresAt.getTime())) {
    attributes.push(`Expires=${expiresAt.toUTCString()}`);
  }
  if (options.secure) {
    attributes.push('Secure');
  }
  return attributes.join('; ');
}

export function serializeClearedSessionCookie(options: { secure?: boolean } = {}): string {
  const attributes = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
  ];
  if (options.secure) {
    attributes.push('Secure');
  }
  return attributes.join('; ');
}

export interface OidcPkcePair {
  codeVerifier: string;
  codeChallenge: string;
}

export function createPkcePair(): OidcPkcePair {
  const codeVerifier = crypto.randomBytes(64).toString('base64url');
  return {
    codeVerifier,
    codeChallenge: createCodeChallenge(codeVerifier),
  };
}

export function createCodeChallenge(codeVerifier: string): string {
  if (codeVerifier.length < 43 || codeVerifier.length > 128) {
    throw new Error('OIDC code_verifier must contain 43 to 128 characters');
  }
  return crypto.createHash('sha256').update(codeVerifier, 'ascii').digest('base64url');
}

export interface OidcStateRecord {
  state: string;
  codeVerifier: string;
  createdAt: string;
  expiresAt: string;
  browserBindingHash?: string | null;
}

export interface OidcStateStorage {
  create(codeVerifier: string, browserBindingHash?: string | null): Promise<OidcStateRecord>;
  consume(state: string, browserBindingHash?: string | null): Promise<OidcStateRecord | null>;
}

export class OidcStateStore {
  private readonly states = new Map<string, OidcStateRecord>();

  constructor(
    private readonly maxEntries = 1_000,
    private readonly ttlMs = 10 * 60_000,
  ) {
    if (!Number.isInteger(maxEntries) || maxEntries <= 0) {
      throw new Error('OIDC state store maxEntries must be positive');
    }
  }

  get size(): number {
    this.prune();
    return this.states.size;
  }

  create(codeVerifier: string, browserBindingHash?: string | null): OidcStateRecord {
    this.prune();
    if (this.states.size >= this.maxEntries) {
      const oldestState = this.states.keys().next().value;
      if (oldestState) {
        this.states.delete(oldestState);
      }
    }
    const createdAtMs = Date.now();
    const record: OidcStateRecord = {
      state: crypto.randomBytes(32).toString('base64url'),
      codeVerifier,
      browserBindingHash: browserBindingHash ?? null,
      createdAt: new Date(createdAtMs).toISOString(),
      expiresAt: new Date(createdAtMs + this.ttlMs).toISOString(),
    };
    this.states.set(record.state, record);
    return record;
  }

  consume(state: string, browserBindingHash?: string | null): OidcStateRecord | null {
    this.prune();
    const record = this.states.get(state);
    if (!record || (record.browserBindingHash && record.browserBindingHash !== browserBindingHash)) {
      return null;
    }
    this.states.delete(state);
    return record;
  }

  prune(): void {
    const nowMs = Date.now();
    for (const [state, record] of this.states) {
      if (new Date(record.expiresAt).getTime() <= nowMs) {
        this.states.delete(state);
      }
    }
  }
}

interface OidcStateRow {
  state: string;
  code_verifier: string;
  browser_binding_hash?: string | null;
  created_at: Date | string;
  expires_at: Date | string;
}

export class PostgresOidcStateStore implements OidcStateStorage {
  constructor(
    private readonly pool: Pool,
    private readonly ttlMs = 10 * 60_000,
  ) {
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
      throw new Error('OIDC state store TTL must be positive');
    }
  }

  async create(codeVerifier: string, browserBindingHash?: string | null): Promise<OidcStateRecord> {
    createCodeChallenge(codeVerifier);
    await this.pruneExpired();
    const result = await this.pool.query<OidcStateRow>(
      `INSERT INTO oidc_pkce_states (state, code_verifier, browser_binding_hash, created_at, expires_at)
       VALUES ($1, $2, $3, now(), now() + ($4 * interval '1 second'))
       RETURNING state, code_verifier, browser_binding_hash, created_at, expires_at`,
      [crypto.randomBytes(32).toString('base64url'), codeVerifier, browserBindingHash ?? null, this.ttlMs / 1_000],
    );
    return mapOidcStateRow(result.rows[0]!);
  }

  async consume(state: string, browserBindingHash?: string | null): Promise<OidcStateRecord | null> {
    if (!state) {
      return null;
    }
    await this.pruneExpired();
    const result = await this.pool.query<OidcStateRow>(
      `DELETE FROM oidc_pkce_states
       WHERE state = $1 AND expires_at > now()
         AND (browser_binding_hash IS NULL OR browser_binding_hash = $2)
       RETURNING state, code_verifier, browser_binding_hash, created_at, expires_at`,
      [state, browserBindingHash ?? null],
    );
    return result.rows[0] ? mapOidcStateRow(result.rows[0]) : null;
  }

  private async pruneExpired(): Promise<void> {
    await this.pool.query('DELETE FROM oidc_pkce_states WHERE expires_at <= now()');
  }
}

class InMemoryOidcStateStorage implements OidcStateStorage {
  private readonly store = new OidcStateStore();

  async create(codeVerifier: string, browserBindingHash?: string | null): Promise<OidcStateRecord> {
    return this.store.create(codeVerifier, browserBindingHash);
  }

  async consume(state: string, browserBindingHash?: string | null): Promise<OidcStateRecord | null> {
    return this.store.consume(state, browserBindingHash);
  }
}

export function createOidcStateStorage(pool?: Pool): OidcStateStorage {
  return pool ? new PostgresOidcStateStore(pool) : new InMemoryOidcStateStorage();
}

function assertPassword(password: string): void {
  if (typeof password !== 'string' || password.length === 0 || password.length > 1_024) {
    throw new Error('Password must contain between 1 and 1024 characters');
  }
}

function parseScryptParameters(value: string): {
  N: number;
  r: number;
  p: number;
} {
  const match = /^N=(\d+),r=(\d+),p=(\d+)$/.exec(value);
  const cost = Number.parseInt(match?.[1] ?? '', 10);
  const blockSize = Number.parseInt(match?.[2] ?? '', 10);
  const parallelization = Number.parseInt(match?.[3] ?? '', 10);
  if (
    !Number.isInteger(cost) ||
    !Number.isInteger(blockSize) ||
    !Number.isInteger(parallelization) ||
    cost < 2 ||
    (cost & (cost - 1)) !== 0 ||
    blockSize < 1 ||
    parallelization < 1
  ) {
    throw new Error('Invalid scrypt parameters');
  }
  return {
    N: cost,
    r: blockSize,
    p: parallelization,
  };
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function normalizeOidcProvisioningInput(input: ProvisionOidcUserInput): Required<
  Pick<ProvisionOidcUserInput, 'provider' | 'subject' | 'email' | 'displayName' | 'orgId'>
> {
  const provider = input.provider.trim();
  const subject = input.subject.trim();
  const email = normalizeEmail(input.email);
  const displayName = input.displayName.trim();
  const orgId = input.orgId.trim();
  if (!provider || !subject || !email || !displayName || !orgId) {
    throw new Error('OIDC provider, subject, email, displayName, and orgId are required');
  }
  if (orgId === 'default') {
    throw new AccountNotFoundError('A verified organization id is required');
  }
  return { provider, subject, email, displayName, orgId };
}

function nowIso(): string {
  return new Date().toISOString();
}

function accountError(error: unknown): never {
  const pgError = error as { code?: string; constraint?: string };
  if (pgError?.code === '23505') {
    throw new AccountConflictError('Account identity already exists');
  }
  throw error;
}

export class InMemoryAccountRepository implements AccountRepository {
  private readonly users = new Map<string, UserAccount>();
  private readonly usersByEmail = new Map<string, string>();
  private readonly identities = new Map<string, string>();
  private readonly memberships = new Map<string, AccountMembership>();
  private readonly orgIds = new Set<string>();
  private readonly sessions = new Map<string, AccountSession>();
  private readonly apiTokens = new Map<string, ApiTokenRecord>();

  async isInitialized(): Promise<boolean> {
    return this.users.size > 0;
  }

  async setup(input: SetupAccountInput): Promise<SetupAccountResult> {
    if (this.users.size > 0) {
      throw new AccountConflictError('Initial account setup has already been completed');
    }
    this.orgIds.add(input.orgId);
    return this.createInitialAccount(input);
  }

  async findUserByEmail(email: string): Promise<UserAccount | null> {
    const userId = this.usersByEmail.get(normalizeEmail(email));
    const user = userId ? this.users.get(userId) : undefined;
    return user ? { ...user } : null;
  }

  async findUserById(userId: string): Promise<UserAccount | null> {
    const user = this.users.get(userId);
    return user ? { ...user } : null;
  }

  async createSession(input: CreateSessionInput): Promise<AccountSession> {
    const createdAt = nowIso();
    const session: AccountSession = {
      id: crypto.randomUUID(),
      userId: input.userId,
      activeOrgId: input.activeOrgId,
      tokenHash: input.tokenHash,
      expiresAt: input.expiresAt,
      revokedAt: null,
      createdAt,
      lastSeenAt: createdAt,
    };
    this.sessions.set(session.id, session);
    return { ...session };
  }

  async findSessionByTokenHash(tokenHash: string): Promise<SessionWithUser | null> {
    const now = Date.now();
    const session = [...this.sessions.values()].find(
      (candidate) =>
        candidate.tokenHash === tokenHash &&
        candidate.revokedAt === null &&
        new Date(candidate.expiresAt).getTime() > now,
    );
    const user = session ? this.users.get(session.userId) : undefined;
    return session && user
      ? {
          session: { ...session },
          user: { ...user },
        }
      : null;
  }

  async touchSession(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (session) {
      session.lastSeenAt = nowIso();
    }
  }

  async revokeSession(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (session) {
      session.revokedAt = nowIso();
    }
  }

  async switchSessionOrg(sessionId: string, userId: string, orgId: string): Promise<void> {
    const membership = this.memberships.get(this.membershipKey(orgId, userId));
    const session = this.sessions.get(sessionId);
    if (!membership || !session || session.userId !== userId) {
      throw new AccountNotFoundError('Session or organization membership was not found');
    }
    session.activeOrgId = orgId;
  }

  async createApiToken(input: CreateApiTokenInput): Promise<ApiTokenRecord> {
    const membership = this.memberships.get(this.membershipKey(input.orgId, input.userId));
    if (!membership) {
      throw new AccountNotFoundError('Organization membership was not found');
    }
    const duplicate = [...this.apiTokens.values()].some(
      (candidate) =>
        (candidate.orgId === input.orgId &&
          candidate.userId === input.userId &&
          candidate.name === input.name) ||
        candidate.tokenHash === input.tokenHash,
    );
    if (duplicate) {
      throw new AccountConflictError('API token name or digest already exists');
    }
    const token: ApiTokenRecord = {
      orgId: input.orgId,
      id: crypto.randomUUID(),
      userId: input.userId,
      name: input.name,
      tokenHash: input.tokenHash,
      role: input.role,
      expiresAt: input.expiresAt ?? null,
      revokedAt: null,
      createdAt: nowIso(),
      lastUsedAt: null,
    };
    this.apiTokens.set(this.tokenKey(token.orgId, token.id), token);
    return { ...token };
  }

  async listApiTokens(orgId: string, userId: string): Promise<ApiTokenRecord[]> {
    return [...this.apiTokens.values()]
      .filter((token) => token.orgId === orgId && token.userId === userId)
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
      .map((token) => ({ ...token }));
  }

  async findApiTokenByHash(tokenHash: string): Promise<ApiTokenLookup | null> {
    const token = [...this.apiTokens.values()].find(
      (candidate) =>
        candidate.tokenHash === tokenHash &&
        candidate.revokedAt === null &&
        (!candidate.expiresAt || new Date(candidate.expiresAt).getTime() > Date.now()),
    );
    const user = token ? this.users.get(token.userId) : undefined;
    return token && user
      ? {
          token: { ...token },
          user: { ...user },
        }
      : null;
  }

  async markApiTokenUsed(orgId: string, tokenId: string): Promise<void> {
    const token = this.apiTokens.get(this.tokenKey(orgId, tokenId));
    if (token) {
      token.lastUsedAt = nowIso();
    }
  }

  async revokeApiToken(orgId: string, tokenId: string, userId: string): Promise<boolean> {
    const token = this.apiTokens.get(this.tokenKey(orgId, tokenId));
    if (!token || token.userId !== userId) {
      return false;
    }
    token.revokedAt = nowIso();
    return true;
  }

  async listMembers(orgId: string): Promise<AccountMembership[]> {
    return [...this.memberships.values()]
      .filter((membership) => membership.orgId === orgId)
      .sort((left, right) => left.userId.localeCompare(right.userId))
      .map((membership) => ({ ...membership }));
  }

  async getMember(orgId: string, userId: string): Promise<AccountMembership | null> {
    const membership = this.memberships.get(this.membershipKey(orgId, userId));
    return membership ? { ...membership } : null;
  }

  async listUserMemberships(userId: string): Promise<AccountMembership[]> {
    return [...this.memberships.values()]
      .filter((membership) => membership.userId === userId)
      .sort((left, right) => left.orgId.localeCompare(right.orgId))
      .map((membership) => ({ ...membership }));
  }

  async createMember(
    input: CreateMemberInput,
  ): Promise<{ user: UserAccount; membership: AccountMembership }> {
    let user: UserAccount | undefined;
    if (input.userId) {
      user = this.users.get(input.userId);
      if (!user) {
        throw new AccountNotFoundError('User was not found');
      }
    } else {
      if (!input.email || !input.displayName) {
        throw new Error('email and displayName are required for a new member');
      }
      user = {
        id: crypto.randomUUID(),
        email: normalizeEmail(input.email),
        displayName: input.displayName,
        passwordHash: input.passwordHash ?? null,
        status: 'active',
        createdAt: nowIso(),
        updatedAt: nowIso(),
      };
      if (this.usersByEmail.has(user.email)) {
        throw new AccountConflictError('User email already exists');
      }
      this.users.set(user.id, user);
      this.usersByEmail.set(user.email, user.id);
    }
    const key = this.membershipKey(input.orgId, user.id);
    if (this.memberships.has(key)) {
      throw new AccountConflictError('Organization membership already exists');
    }
    const membership: AccountMembership = {
      orgId: input.orgId,
      userId: user.id,
      role: input.role,
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };
    this.memberships.set(key, membership);
    return {
      user: { ...user },
      membership: { ...membership },
    };
  }

  async provisionOidcUser(input: ProvisionOidcUserInput): Promise<ProvisionOidcUserResult> {
    const normalized = normalizeOidcProvisioningInput(input);
    const identityKey = this.identityKey(normalized.provider, normalized.subject);
    let userId = this.identities.get(identityKey);
    let user = userId ? this.users.get(userId) : undefined;

    if (!user) {
      userId = this.usersByEmail.get(normalized.email);
      user = userId ? this.users.get(userId) : undefined;
      if (user && input.emailVerified !== true) throw new OidcEmailUnverifiedError();
    }

    if (!user) {
      const createdAt = nowIso();
      user = {
        id: crypto.randomUUID(),
        email: normalized.email,
        displayName: normalized.displayName,
        passwordHash: null,
        status: 'active',
        createdAt,
        updatedAt: createdAt,
      };
      this.users.set(user.id, user);
      this.usersByEmail.set(user.email, user.id);
    }

    if (user.status !== 'active') {
      throw new AccountDisabledError();
    }

    this.identities.set(identityKey, user.id);
    this.orgIds.add(normalized.orgId);
    const membershipKey = this.membershipKey(normalized.orgId, user.id);
    const current = this.memberships.get(membershipKey);
    const membership: AccountMembership = current
      ? {
          ...current,
          role: input.role,
          updatedAt: nowIso(),
        }
      : {
          orgId: normalized.orgId,
          userId: user.id,
          role: input.role,
          createdAt: nowIso(),
          updatedAt: nowIso(),
        };
    this.memberships.set(membershipKey, membership);
    return {
      user: { ...user },
      membership: { ...membership },
    };
  }

  async findOidcSubject(userId: string, provider: string): Promise<string | null> {
    for (const [key, linkedUserId] of this.identities) {
      const [linkedProvider, subject] = JSON.parse(key) as [string, string];
      if (linkedUserId === userId && linkedProvider === provider) return subject;
    }
    return null;
  }

  async updateMember(input: UpdateMemberInput): Promise<AccountMembership> {
    const key = this.membershipKey(input.orgId, input.userId);
    const membership = this.memberships.get(key);
    if (!membership) {
      throw new AccountNotFoundError('Organization membership was not found');
    }
    if (membership.role === 'owner' && input.role !== 'owner') {
      this.assertAnotherOwnerExists(input.orgId, input.userId);
    }
    membership.role = input.role;
    membership.updatedAt = nowIso();
    return { ...membership };
  }

  async deleteMember(orgId: string, userId: string): Promise<void> {
    const key = this.membershipKey(orgId, userId);
    const membership = this.memberships.get(key);
    if (!membership) {
      throw new AccountNotFoundError('Organization membership was not found');
    }
    if (membership.role === 'owner') {
      this.assertAnotherOwnerExists(orgId, userId);
    }
    this.memberships.delete(key);
    for (const [tokenKey, token] of this.apiTokens) {
      if (token.orgId === orgId && token.userId === userId) {
        this.apiTokens.delete(tokenKey);
      }
    }
  }

  private createInitialAccount(input: SetupAccountInput): SetupAccountResult {
    const email = normalizeEmail(input.email);
    const createdAt = nowIso();
    const user: UserAccount = {
      id: crypto.randomUUID(),
      email,
      displayName: input.displayName,
      passwordHash: hashPassword(input.password),
      status: 'active',
      createdAt,
      updatedAt: createdAt,
    };
    const membership: AccountMembership = {
      orgId: input.orgId,
      userId: user.id,
      role: 'owner',
      createdAt,
      updatedAt: createdAt,
    };
    this.users.set(user.id, user);
    this.usersByEmail.set(email, user.id);
    this.memberships.set(this.membershipKey(membership.orgId, membership.userId), membership);
    return {
      user: { ...user },
      membership: { ...membership },
    };
  }

  private assertAnotherOwnerExists(orgId: string, excludedUserId: string): void {
    const ownerCount = [...this.memberships.values()].filter(
      (membership) =>
        membership.orgId === orgId &&
        membership.role === 'owner' &&
        membership.userId !== excludedUserId,
    ).length;
    if (ownerCount === 0) {
      throw new LastOwnerError();
    }
  }

  private membershipKey(orgId: string, userId: string): string {
    return `${orgId}:${userId}`;
  }

  private identityKey(provider: string, subject: string): string {
    return JSON.stringify([provider, subject]);
  }

  private tokenKey(orgId: string, tokenId: string): string {
    return `${orgId}:${tokenId}`;
  }
}

interface UserRow {
  id: string;
  email: string;
  display_name: string;
  password_hash: string | null;
  status: 'active' | 'disabled';
  created_at: Date | string;
  updated_at: Date | string;
}

interface MembershipRow {
  org_id: string;
  user_id: string;
  role: AccountRole;
  created_at: Date | string;
  updated_at: Date | string;
}

interface SessionRow {
  id: string;
  user_id: string;
  active_org_id: string | null;
  token_hash: string;
  expires_at: Date | string;
  revoked_at: Date | string | null;
  created_at: Date | string;
  last_seen_at: Date | string;
}

interface ApiTokenRow {
  org_id: string;
  id: string;
  user_id: string;
  name: string;
  token_hash?: string;
  role: AccountRole;
  expires_at: Date | string | null;
  revoked_at: Date | string | null;
  created_at: Date | string;
  last_used_at: Date | string | null;
}

interface SessionWithUserRow {
  session_id: string;
  session_user_id: string;
  active_org_id: string | null;
  session_token_hash: string;
  session_expires_at: Date | string;
  session_revoked_at: Date | string | null;
  session_created_at: Date | string;
  session_last_seen_at: Date | string;
  id: string;
  email: string;
  display_name: string;
  password_hash: string | null;
  status: 'active' | 'disabled';
  created_at: Date | string;
  updated_at: Date | string;
}

export class PostgresAccountRepository implements AccountRepository {
  constructor(private readonly pool: Pool) {}

  async isInitialized(): Promise<boolean> {
    const result = await this.pool.query<{ initialized: boolean }>(
      'SELECT EXISTS (SELECT 1 FROM users) AS initialized',
    );
    return result.rows[0]?.initialized === true;
  }

  async setup(input: SetupAccountInput): Promise<SetupAccountResult> {
    try {
      return await withOrgTransaction(this.pool, input.orgId, async (client) => {
        await client.query(`SELECT pg_advisory_xact_lock(1056004)`);
        const existing = await client.query<{ initialized: boolean }>(
          'SELECT EXISTS (SELECT 1 FROM users) AS initialized',
        );
        if (existing.rows[0]?.initialized) {
          throw new AccountConflictError('Initial account setup has already been completed');
        }
        const createdAt = nowIso();
        const user = await this.insertUser(client, {
          email: input.email,
          displayName: input.displayName,
          passwordHash: hashPassword(input.password),
        }, createdAt);
        await client.query(
          `INSERT INTO orgs (id, slug) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING`,
          [input.orgId, input.orgSlug ?? `org-${input.orgId.slice(0, 8)}`],
        );
        const membership = await this.insertMembership(client, input.orgId, user.id, 'owner', createdAt);
        await client.query(
          `INSERT INTO org_settings (org_id, updated_by) VALUES ($1, $2)
           ON CONFLICT (org_id) DO UPDATE SET updated_by = EXCLUDED.updated_by, updated_at = now()`,
          [input.orgId, user.id],
        );
        return { user, membership };
      });
    } catch (error) {
      return accountError(error);
    }
  }

  async findUserByEmail(email: string): Promise<UserAccount | null> {
    const result = await this.pool.query<UserRow>(
      'SELECT * FROM users WHERE email = $1',
      [normalizeEmail(email)],
    );
    return result.rows[0] ? mapUserRow(result.rows[0]) : null;
  }

  async findUserById(userId: string): Promise<UserAccount | null> {
    const result = await this.pool.query<UserRow>('SELECT * FROM users WHERE id = $1', [userId]);
    return result.rows[0] ? mapUserRow(result.rows[0]) : null;
  }

  async createSession(input: CreateSessionInput): Promise<AccountSession> {
    const result = await this.pool.query<SessionRow>(
      `INSERT INTO sessions (id, user_id, active_org_id, token_hash, expires_at)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [crypto.randomUUID(), input.userId, input.activeOrgId, input.tokenHash, input.expiresAt],
    );
    return mapSessionRow(result.rows[0]!);
  }

  async findSessionByTokenHash(tokenHash: string): Promise<SessionWithUser | null> {
    const result = await this.pool.query<SessionWithUserRow>(
      `SELECT
         s.id AS session_id,
         s.user_id AS session_user_id,
         s.active_org_id,
         s.token_hash AS session_token_hash,
         s.expires_at AS session_expires_at,
         s.revoked_at AS session_revoked_at,
         s.created_at AS session_created_at,
         s.last_seen_at AS session_last_seen_at,
         u.*
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1
         AND s.revoked_at IS NULL
         AND s.expires_at > now()
         AND u.status = 'active'`,
      [tokenHash],
    );
    const row = result.rows[0];
    if (!row) {
      return null;
    }
    return {
      session: {
        id: row.session_id,
        userId: row.session_user_id,
        activeOrgId: row.active_org_id,
        tokenHash: row.session_token_hash,
        expiresAt: toIso(row.session_expires_at),
        revokedAt: toDateOrNull(row.session_revoked_at),
        createdAt: toIso(row.session_created_at),
        lastSeenAt: toIso(row.session_last_seen_at),
      },
      user: mapUserRow({
        id: row.id,
        email: row.email,
        display_name: row.display_name,
        password_hash: row.password_hash,
        status: row.status,
        created_at: row.created_at,
        updated_at: row.updated_at,
      }),
    };
  }

  async touchSession(sessionId: string): Promise<void> {
    await this.pool.query(
      `UPDATE sessions SET last_seen_at = now() WHERE id = $1 AND revoked_at IS NULL`,
      [sessionId],
    );
  }

  async revokeSession(sessionId: string): Promise<void> {
    await this.pool.query(
      `UPDATE sessions SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL`,
      [sessionId],
    );
  }

  async switchSessionOrg(sessionId: string, userId: string, orgId: string): Promise<void> {
    await withOrgTransaction(this.pool, orgId, async (client) => {
      const membership = await client.query(
        `SELECT 1 FROM org_memberships WHERE org_id = $1 AND user_id = $2`,
        [orgId, userId],
      );
      if (membership.rowCount !== 1) {
        throw new AccountNotFoundError('Organization membership was not found');
      }
      await client.query(
        `UPDATE sessions SET active_org_id = $1, last_seen_at = now() WHERE id = $2 AND user_id = $3`,
        [orgId, sessionId, userId],
      );
    });
  }

  async createApiToken(input: CreateApiTokenInput): Promise<ApiTokenRecord> {
    try {
      return await withOrgTransaction(this.pool, input.orgId, async (client) => {
        const result = await client.query<ApiTokenRow>(
          `INSERT INTO api_tokens
             (org_id, id, user_id, name, token_hash, role, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           RETURNING *`,
          [
            input.orgId,
            crypto.randomUUID(),
            input.userId,
            input.name,
            input.tokenHash,
            input.role,
            input.expiresAt ?? null,
          ],
        );
        return mapApiTokenRow(result.rows[0]!, input.tokenHash);
      });
    } catch (error) {
      return accountError(error);
    }
  }

  async listApiTokens(orgId: string, userId: string): Promise<ApiTokenRecord[]> {
    return withOrgTransaction(this.pool, orgId, async (client) => {
      const result = await client.query<ApiTokenRow>(
        `SELECT * FROM api_tokens WHERE org_id = $1 AND user_id = $2 ORDER BY created_at DESC`,
        [orgId, userId],
      );
      return result.rows.map((row) => mapApiTokenRow(row));
    });
  }

  async findApiTokenByHash(tokenHash: string): Promise<ApiTokenLookup | null> {
    const tokenResult = await this.pool.query<ApiTokenRow>(
      `SELECT * FROM lookup_api_token_by_hash($1)`,
      [tokenHash],
    );
    const tokenRow = tokenResult.rows[0];
    if (!tokenRow) {
      return null;
    }
    const token = mapApiTokenRow(tokenRow, tokenHash);
    if (token.revokedAt || (token.expiresAt && new Date(token.expiresAt).getTime() <= Date.now())) {
      return null;
    }
    const user = await this.findUserById(token.userId);
    return user && user.status === 'active' ? { token, user } : null;
  }

  async markApiTokenUsed(orgId: string, tokenId: string): Promise<void> {
    await withOrgTransaction(this.pool, orgId, async (client) => {
      await client.query(
        `UPDATE api_tokens SET last_used_at = now() WHERE org_id = $1 AND id = $2`,
        [orgId, tokenId],
      );
    });
  }

  async revokeApiToken(orgId: string, tokenId: string, userId: string): Promise<boolean> {
    return withOrgTransaction(this.pool, orgId, async (client) => {
      const result = await client.query(
        `UPDATE api_tokens
         SET revoked_at = now()
         WHERE org_id = $1 AND id = $2 AND user_id = $3 AND revoked_at IS NULL`,
        [orgId, tokenId, userId],
      );
      return result.rowCount === 1;
    });
  }

  async listMembers(orgId: string): Promise<AccountMembership[]> {
    return withOrgTransaction(this.pool, orgId, async (client) => {
      const result = await client.query<MembershipRow>(
        `SELECT * FROM org_memberships WHERE org_id = $1 ORDER BY user_id`,
        [orgId],
      );
      return result.rows.map(mapMembershipRow);
    });
  }

  async getMember(orgId: string, userId: string): Promise<AccountMembership | null> {
    return withOrgTransaction(this.pool, orgId, async (client) => {
      const result = await client.query<MembershipRow>(
        `SELECT * FROM org_memberships WHERE org_id = $1 AND user_id = $2`,
        [orgId, userId],
      );
      return result.rows[0] ? mapMembershipRow(result.rows[0]) : null;
    });
  }

  async listUserMemberships(userId: string): Promise<AccountMembership[]> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.user_id', $1, true)`, [userId]);
      const result = await client.query<MembershipRow>(
        `SELECT * FROM list_org_memberships_for_user($1) ORDER BY org_id`,
        [userId],
      );
      await client.query('COMMIT');
      return result.rows.map(mapMembershipRow);
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async createMember(
    input: CreateMemberInput,
  ): Promise<{ user: UserAccount; membership: AccountMembership }> {
    try {
      return await withOrgTransaction(this.pool, input.orgId, async (client) => {
        let user: UserAccount;
        if (input.userId) {
          const userResult = await client.query<UserRow>(
            'SELECT * FROM users WHERE id = $1',
            [input.userId],
          );
          if (!userResult.rows[0]) {
            throw new AccountNotFoundError('User was not found');
          }
          user = mapUserRow(userResult.rows[0]);
        } else {
          if (!input.email || !input.displayName) {
            throw new Error('email and displayName are required for a new member');
          }
          user = await this.insertUser(client, {
            email: input.email,
            displayName: input.displayName,
            passwordHash: input.passwordHash ?? null,
          }, nowIso());
        }
        const membership = await this.insertMembership(
          client,
          input.orgId,
          user.id,
          input.role,
          nowIso(),
        );
        return { user, membership };
      });
    } catch (error) {
      return accountError(error);
    }
  }

  async provisionOidcUser(input: ProvisionOidcUserInput): Promise<ProvisionOidcUserResult> {
    const normalized = normalizeOidcProvisioningInput(input);
    try {
      return await withOrgTransaction(this.pool, normalized.orgId, async (client) => {
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
          JSON.stringify([normalized.provider, normalized.subject]),
        ]);
        await client.query(
          `INSERT INTO orgs (id, slug) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING`,
          [normalized.orgId, `org-${normalized.orgId}`],
        );

        const identityResult = await client.query<{ user_id: string }>(
          `SELECT user_id FROM user_identities WHERE provider = $1 AND subject = $2`,
          [normalized.provider, normalized.subject],
        );
        let userId = identityResult.rows[0]?.user_id;
        let user: UserAccount | undefined;

        if (userId) {
          const userResult = await client.query<UserRow>(
            'SELECT * FROM users WHERE id = $1',
            [userId],
          );
          user = userResult.rows[0] ? mapUserRow(userResult.rows[0]) : undefined;
        } else {
          const userResult = await client.query<UserRow>(
            'SELECT * FROM users WHERE email = $1',
            [normalized.email],
          );
          user = userResult.rows[0] ? mapUserRow(userResult.rows[0]) : undefined;
          if (user && input.emailVerified !== true) throw new OidcEmailUnverifiedError();
          userId = user?.id;
        }

        if (!user) {
          user = await this.insertUser(client, {
            email: normalized.email,
            displayName: normalized.displayName,
            passwordHash: null,
          }, nowIso());
          userId = user.id;
        }

        if (user.status !== 'active' || !userId) {
          throw new AccountDisabledError();
        }

        await client.query(
          `INSERT INTO user_identities (user_id, provider, subject)
           VALUES ($1, $2, $3)
           ON CONFLICT (provider, subject) DO NOTHING`,
          [userId, normalized.provider, normalized.subject],
        );
        const membershipResult = await client.query<MembershipRow>(
          `INSERT INTO org_memberships (org_id, user_id, role)
           VALUES ($1, $2, $3)
           ON CONFLICT (org_id, user_id)
           DO UPDATE SET role = EXCLUDED.role, updated_at = now()
           RETURNING *`,
          [normalized.orgId, userId, input.role],
        );
        return {
          user,
          membership: mapMembershipRow(membershipResult.rows[0]!),
        };
      });
    } catch (error) {
      return accountError(error);
    }
  }

  async findOidcSubject(userId: string, provider: string): Promise<string | null> {
    const result = await this.pool.query<{ subject: string }>(
      'SELECT subject FROM user_identities WHERE user_id = $1 AND provider = $2 ORDER BY created_at LIMIT 1',
      [userId, provider],
    );
    return result.rows[0]?.subject ?? null;
  }

  async updateMember(input: UpdateMemberInput): Promise<AccountMembership> {
    return withOrgTransaction(this.pool, input.orgId, async (client) => {
      const currentResult = await client.query<{ role: AccountRole }>(
        `SELECT role FROM org_memberships WHERE org_id = $1 AND user_id = $2`,
        [input.orgId, input.userId],
      );
      const currentRole = currentResult.rows[0]?.role;
      if (!currentRole) {
        throw new AccountNotFoundError('Organization membership was not found');
      }
      if (currentRole === 'owner' && input.role !== 'owner') {
        await this.assertAnotherOwnerExists(client, input.orgId, input.userId);
      }
      const result = await client.query<MembershipRow>(
        `UPDATE org_memberships SET role = $1, updated_at = now()
         WHERE org_id = $2 AND user_id = $3
         RETURNING *`,
        [input.role, input.orgId, input.userId],
      );
      return mapMembershipRow(result.rows[0]!);
    });
  }

  async deleteMember(orgId: string, userId: string): Promise<void> {
    await withOrgTransaction(this.pool, orgId, async (client) => {
      const currentResult = await client.query<{ role: AccountRole }>(
        `SELECT role FROM org_memberships WHERE org_id = $1 AND user_id = $2`,
        [orgId, userId],
      );
      const currentRole = currentResult.rows[0]?.role;
      if (!currentRole) {
        throw new AccountNotFoundError('Organization membership was not found');
      }
      if (currentRole === 'owner') {
        await this.assertAnotherOwnerExists(client, orgId, userId);
      }
      const result = await client.query(
        `DELETE FROM org_memberships WHERE org_id = $1 AND user_id = $2`,
        [orgId, userId],
      );
    });
  }

  private async insertUser(
    client: PoolClient,
    input: {
      email: string;
      displayName: string;
      passwordHash: string | null;
    },
    createdAt: string,
  ): Promise<UserAccount> {
    const result = await client.query<UserRow>(
      `INSERT INTO users (id, email, display_name, password_hash, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $5)
       RETURNING *`,
      [
        crypto.randomUUID(),
        normalizeEmail(input.email),
        input.displayName,
        input.passwordHash,
        createdAt,
      ],
    );
    return mapUserRow(result.rows[0]!);
  }

  private async insertMembership(
    client: PoolClient,
    orgId: string,
    userId: string,
    role: AccountRole,
    createdAt: string,
  ): Promise<AccountMembership> {
    const result = await client.query<MembershipRow>(
      `INSERT INTO org_memberships (org_id, user_id, role, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $4)
       RETURNING *`,
      [orgId, userId, role, createdAt],
    );
    return mapMembershipRow(result.rows[0]!);
  }

  private async assertAnotherOwnerExists(
    client: PoolClient,
    orgId: string,
    excludedUserId: string,
  ): Promise<void> {
    const result = await client.query<{ owner_count: string }>(
      `SELECT count(*) AS owner_count
       FROM org_memberships
       WHERE org_id = $1 AND role = 'owner' AND user_id <> $2`,
      [orgId, excludedUserId],
    );
    if (Number.parseInt(result.rows[0]?.owner_count ?? '0', 10) === 0) {
      throw new LastOwnerError();
    }
  }
}

export class MemoryAccountRepository extends InMemoryAccountRepository {}

export function createAccountRepository(pool?: Pool): AccountRepository {
  return pool ? new PostgresAccountRepository(pool) : new InMemoryAccountRepository();
}

function mapUserRow(row: UserRow): UserAccount {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    passwordHash: row.password_hash,
    status: row.status,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function mapMembershipRow(row: MembershipRow): AccountMembership {
  return {
    orgId: row.org_id,
    userId: row.user_id,
    role: row.role,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function mapSessionRow(row: SessionRow): AccountSession {
  return {
    id: row.id,
    userId: row.user_id,
    activeOrgId: row.active_org_id,
    tokenHash: row.token_hash,
    expiresAt: toIso(row.expires_at),
    revokedAt: toDateOrNull(row.revoked_at),
    createdAt: toIso(row.created_at),
    lastSeenAt: toIso(row.last_seen_at),
  };
}

function mapApiTokenRow(row: ApiTokenRow, tokenHash = ''): ApiTokenRecord {
  return {
    orgId: row.org_id,
    id: row.id,
    userId: row.user_id,
    name: row.name,
    tokenHash: row.token_hash ?? tokenHash,
    role: row.role,
    expiresAt: toDateOrNull(row.expires_at),
    revokedAt: toDateOrNull(row.revoked_at),
    createdAt: toIso(row.created_at),
    lastUsedAt: toDateOrNull(row.last_used_at),
  };
}

function mapOidcStateRow(row: OidcStateRow): OidcStateRecord {
  return {
    state: row.state,
    codeVerifier: row.code_verifier,
    browserBindingHash: row.browser_binding_hash ?? null,
    createdAt: toIso(row.created_at),
    expiresAt: toIso(row.expires_at),
  };
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function toDateOrNull(value: Date | string | null): string | null {
  return value === null ? null : toIso(value);
}
