import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import {
  evaluateCrossModelGate,
  parseCrossModelReview,
} from '@aidevos-open/coder';
import {
  GitOidSchema,
  ForgeKindSchema,
  type AttestationPayload,
  type Attestor,
  type CoderBackendName,
  type ForgeEvent,
  type ForgeKind,
  type GitForgeAdapter,
  type WorkflowDefinition,
} from '@aidevos-open/contracts';
import {
  createDbPool,
  createProductRepository,
  InMemoryDeliveryPlanRepository,
  InMemoryRequirementRepository,
  PgDeliveryPlanRepository,
  PgRequirementRepository,
  withOrgTransaction,
  type DeliveryPlanRepository,
  type ProductRepository,
  type RequirementRepository,
} from '@aidevos-open/db';
import {
  createLocalEcdsaSigner,
  createObjectStoreFromEnv,
  createVaultTransitSigner,
  EcdsaKmsAttestor,
  HmacKeyringAttestor,
  type ObjectStore,
} from '@aidevos-open/evidence';
import {
  assertAllowedForgeInstance,
  DefaultSecretResolver,
  GitForgeRegistry,
  GiteaForgeAdapter,
  GitHubForgeAdapter,
  GitLabForgeAdapter,
  type SecretResolver,
} from '@aidevos-open/forge';
import {
  compileIssueToOpenSpecDraft,
  computeBundleShaOverFiles,
  detectBatchPathOverlaps,
  lintOpenSpec,
  resolveRequiredApprovers,
  validateAndCompileWorkflow,
  type IssueCompileInput,
  type OpenSpecInput,
  type ScannedSpecFile,
} from '@aidevos-open/openspec';
import {
  buildUntrustedIssueSnapshot,
  evaluateClarificationResume,
  evaluateIssueIntakeAdmission,
  evaluateRevisionRequest,
  ISSUE_TRIAGE_TO_SPEC_BUG_TEMPLATE,
  ISSUE_TRIAGE_TO_SPEC_FEATURE_TEMPLATE,
  planSpecPrSupersession,
  reserveIssueChangeKey,
  selectIssueProfile,
  verifySpecLandingProof,
  type IssueIntakeAction,
  type LandingProofFile,
  type VerifySpecLandingProofInput,
} from '@aidevos-open/issue-intake';
import {
  buildOpenSpecArchivePath,
  DagSchedulerEngine,
  planBatchExecutionWaves,
} from '@aidevos-open/orchestration';
import {
  hasRequiredRole,
  verifyOidcBearerTokenAsync,
  type EnterpriseRole,
  type OidcVerifierConfig,
  type VerifiedIdentity,
} from './auth/oidc.js';
import {
  AccountConflictError,
  AccountDisabledError,
  AccountNotFoundError,
  OidcEmailUnverifiedError,
  LastOwnerError,
  PERSONAL_ACCESS_TOKEN_PREFIX,
  createAccountRepository,
  createOidcStateStorage,
  createPkcePair,
  generatePersonalAccessToken,
  generateSessionToken,
  getSessionTokenFromCookieHeader,
  hashPersonalAccessToken,
  hashPassword,
  hashSessionToken,
  mapAccountRoleToEnterpriseRole,
  mapEnterpriseRoleToAccountRole,
  serializeClearedSessionCookie,
  serializeSessionCookie,
  verifyPassword,
  type AccountMembership,
  type AccountRepository,
  type AccountRole,
  type ApiTokenRecord,
  type ProvisionOidcUserResult,
  type UserAccount,
} from './auth/accounts.js';
import { ControlPlaneOrchestrator } from './orchestrator-store.js';
import {
  createIssueIntakeRepository,
  type IssueIntakeRepository,
  type IssueIntakeRow,
} from './issue-intake-store.js';
import { PgIssueOrchestrationRepository } from './pg-issue-orchestration-repo.js';
import { PgSpecStore } from './pg-spec-store.js';
import { TrustedEvidenceAndPublisher } from './publisher-service.js';
import {
  InMemorySpecStore,
  SpecSyncService,
  type ProjectRecord,
  type SpecStore,
  type StoredSpecRevision,
} from './spec-sync-service.js';
import {
  captureSanitizedIssueSnapshot,
  enrichSpecAuthoringClaimContext,
  executeSpecAuthoringSystemTask,
} from './spec-authoring-lifecycle.js';
import { registerSettingsRoutes, rejectSuspiciousSecrets } from './settings-routes.js';
import {
  registerProductRoutes,
  type ProductAccessResolution,
} from './product-routes.js';
import {
  registerRequirementRoutes,
  type RequirementAccessResolution,
} from './requirement-routes.js';
import { DeliveryPlanOrchestrator } from './delivery-plan-orchestrator.js';
import { registerDeliveryPlanRoutes } from './delivery-plan-routes.js';
import {
  registerCollaborationRoutes,
  type ReviewCommentInput,
} from './collaboration-routes.js';
import {
  registerTrackerRoutes,
  type TriageCapacityPolicyOverrides,
  type TrackerWebhookSecrets,
} from './tracker-routes.js';
import {
  ControlPlaneMetrics,
  PersistentRunLogStore,
  TokenBudgetTracker,
  resolveTraceContext,
  type TraceContext,
} from './observability.js';

export interface ControlPlaneOptions {
  authMode?: 'oidc' | 'local' | 'dev';
  allowInsecureDevInProd?: boolean;
  oidcConfig?: OidcVerifierConfig;
  oidcBrowserConfig?: OidcBrowserConfig;
  workerAuthToken?: string;
  enforceSegregationOfDuties?: boolean;
  pool?: Pool;
  accountRepository?: AccountRepository;
  specStore?: SpecStore;
  issueIntakeRepository?: IssueIntakeRepository;
  productRepository?: ProductRepository;
  scheduler?: DagSchedulerEngine;
  attestor?: Attestor;
  objectStore?: ObjectStore;
  secretResolver?: SecretResolver;
  forgeAdapters?: GitForgeAdapter[];
  objectStoreRoot?: string;
  webhookSecrets?: Partial<Record<ForgeKind, string>>;
  trackerWebhookSecrets?: TrackerWebhookSecrets;
  triageCapacityPolicy?: TriageCapacityPolicyOverrides;
  webDistDir?: string;
  logger?: boolean;
}

export interface LeaseReapResult {
  reapedTaskIds: string[];
  pgReaped: number;
}

export interface ControlPlaneApp extends FastifyInstance {
  reapExpiredLeasesInternal(): Promise<LeaseReapResult>;
}

export interface OidcBrowserConfig {
  authorizationEndpoint?: string;
  authorizationUrl?: string;
  tokenEndpoint?: string;
  clientId: string;
  redirectUri: string;
  clientSecret?: string;
  scopes?: string[];
  additionalParams?: Record<string, string>;
  postLoginRedirectUrl?: string;
  fetchImpl?: typeof fetch;
}

const DEFAULT_ORG_ID = '00000000-0000-0000-0000-000000000001';
const DEFAULT_ORG_SLUG = 'default';
const FORGE_SECRET_REF_PATTERN = /^(env|vault|kms):\/\/[^\s]+$/;
const DEFAULT_CAPACITY_POLICY = {
  id: 'default',
  scope: 'org',
  maxConcurrentRuns: 10,
  maxConcurrentTasks: 20,
  maxReworkLoops: 2,
  sandboxTimeoutSec: 900,
} as const;

function isAccountRole(value: unknown): value is AccountRole {
  return value === 'owner' || value === 'maintainer' || value === 'reviewer' || value === 'viewer';
}

function selectHighestEnterpriseRole(roles: EnterpriseRole[]): EnterpriseRole {
  const priority: Record<EnterpriseRole, number> = {
    viewer: 1,
    approver: 2,
    operator: 3,
    org_admin: 4,
  };
  return roles.reduce<EnterpriseRole>(
    (highest, role) => (priority[role] > priority[highest] ? role : highest),
    'viewer',
  );
}

function reportedTokenUsage(tokenUsage: {
  totalTokens?: number;
  inputTokens?: number;
  outputTokens?: number;
  promptTokens?: number;
  completionTokens?: number;
} | undefined): number | null {
  const validTokens = (value: number | undefined): number | null =>
    Number.isSafeInteger(value) && (value ?? -1) >= 0 ? (value as number) : null;
  const totalTokens = validTokens(tokenUsage?.totalTokens);
  if (totalTokens !== null) return totalTokens;
  const promptTokens = validTokens(tokenUsage?.inputTokens ?? tokenUsage?.promptTokens);
  const completionTokens = validTokens(tokenUsage?.outputTokens ?? tokenUsage?.completionTokens);
  if (promptTokens === null && completionTokens === null) return null;
  return (promptTokens ?? 0) + (completionTokens ?? 0);
}

function readOidcProfileClaims(
  idToken: string,
  subject: string,
): { email: string; displayName: string; emailVerified: boolean } {
  const payloadSegment = idToken.split('.')[1] ?? '';
  const padded = payloadSegment.replace(/-/g, '+').replace(/_/g, '/');
  const payload = JSON.parse(
    Buffer.from(padded + '='.repeat((4 - (padded.length % 4)) % 4), 'base64').toString('utf8'),
  ) as {
    email?: unknown;
    email_verified?: unknown;
    name?: unknown;
    preferred_username?: unknown;
  };
  const email =
    typeof payload.email === 'string' && payload.email.trim() ? payload.email.trim() : subject;
  const name =
    typeof payload.name === 'string' && payload.name.trim()
      ? payload.name.trim()
      : typeof payload.preferred_username === 'string' && payload.preferred_username.trim()
        ? payload.preferred_username.trim()
        : email;
  return { email, displayName: name, emailVerified: payload.email_verified === true };
}

function sanitizeOidcPostLoginRedirect(value?: string): string {
  const fallback = '/';
  if (!value || !value.startsWith('/') || value.startsWith('//')) {
    return fallback;
  }
  try {
    const base = new URL('https://oidc-post-login.invalid');
    const resolved = new URL(value, base);
    if (resolved.origin !== base.origin) {
      return fallback;
    }
    return `${resolved.pathname}${resolved.search}${resolved.hash}`;
  } catch {
    return fallback;
  }
}

class OidcTokenExchangeError extends Error {}

async function exchangeOidcAuthorizationCode(input: {
  tokenEndpoint: string;
  clientId: string;
  clientSecret?: string;
  redirectUri: string;
  code: string;
  codeVerifier: string;
  fetchImpl?: typeof fetch;
}): Promise<string> {
  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    code: input.code,
    redirect_uri: input.redirectUri,
    client_id: input.clientId,
    code_verifier: input.codeVerifier,
  });
  if (input.clientSecret) {
    form.set('client_secret', input.clientSecret);
  }

  let response: Response;
  try {
    response = await (input.fetchImpl ?? fetch)(input.tokenEndpoint, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: form,
    });
  } catch {
    throw new OidcTokenExchangeError('OIDC token endpoint request failed');
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new OidcTokenExchangeError('OIDC token endpoint returned invalid JSON');
  }
  if (!response.ok || !payload || typeof payload !== 'object') {
    throw new OidcTokenExchangeError('OIDC token exchange failed');
  }
  const idToken = (payload as { id_token?: unknown }).id_token;
  if (typeof idToken !== 'string' || !idToken) {
    throw new OidcTokenExchangeError('OIDC token response did not contain id_token');
  }
  return idToken;
}

function lowestAccountRole(left: AccountRole, right: AccountRole): AccountRole {
  const rank: Record<AccountRole, number> = {
    viewer: 0,
    reviewer: 1,
    maintainer: 2,
    owner: 3,
  };
  return rank[left] <= rank[right] ? left : right;
}

function requiredString(
  body: Record<string, unknown>,
  field: string | string[],
  maxLength: number,
): string {
  const fieldNames = Array.isArray(field) ? field : [field];
  const fieldName = fieldNames.find((candidate) => body[candidate] !== undefined) ?? fieldNames[0]!;
  const value = body[fieldName];
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > maxLength) {
    throw new Error(`${fieldName} must be a non-empty string of at most ${maxLength} characters`);
  }
  return value.trim();
}

function parseOptionalFutureDate(value: unknown, field: string): string | null {
  if (value === undefined || value === null || value === '') {
    return null;
  }
  if (typeof value !== 'string') {
    throw new Error(`${field} must be an ISO-8601 timestamp`);
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime()) || parsed.getTime() <= Date.now()) {
    throw new Error(`${field} must be a future ISO-8601 timestamp`);
  }
  return parsed.toISOString();
}

function sendAccountError(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof AccountConflictError) {
    return reply.code(409).send({ error: error.code, message: error.message });
  }
  if (error instanceof LastOwnerError) {
    return reply.code(409).send({ error: error.code, message: error.message });
  }
  if (error instanceof AccountNotFoundError) {
    return reply.code(404).send({ error: error.code, message: error.message });
  }
  return reply.code(400).send({
    error: 'account_request_invalid',
    message: error instanceof Error ? error.message : 'Account request is invalid',
  });
}

function publicUser(user: UserAccount): Omit<UserAccount, 'passwordHash'> {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    status: user.status,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}

function publicApiToken(token: ApiTokenRecord): Omit<ApiTokenRecord, 'tokenHash'> {
  return {
    orgId: token.orgId,
    id: token.id,
    userId: token.userId,
    name: token.name,
    role: token.role,
    expiresAt: token.expiresAt,
    revokedAt: token.revokedAt,
    createdAt: token.createdAt,
    lastUsedAt: token.lastUsedAt,
  };
}

export interface ReviewMergedRunCandidate {
  id: string;
  orgId: string;
  projectId: string;
  headSha: string | null;
  generation: number;
}

export interface ReviewMergedPullRequestRef {
  orgId: string;
  projectId: string;
  externalId: string | null;
}

export interface ReviewMergedMatch {
  runId: string;
  generation: number;
}

export async function findReviewMergedMatch(input: {
  orgId: string;
  projectId: string;
  reviewId?: string;
  headSha?: string;
  runs: ReviewMergedRunCandidate[];
  getPullRequest: (
    runId: string,
    generation: number,
  ) => Promise<ReviewMergedPullRequestRef | null>;
}): Promise<ReviewMergedMatch | null> {
  const projectRuns = input.runs.filter(
    (run) => run.orgId === input.orgId && run.projectId === input.projectId,
  );

  if (input.reviewId !== undefined) {
    const matches: ReviewMergedMatch[] = [];
    for (const run of projectRuns) {
      for (let generation = run.generation; generation >= 1; generation -= 1) {
        const pullRequest = await input.getPullRequest(run.id, generation);
        if (
          pullRequest &&
          pullRequest.orgId === input.orgId &&
          pullRequest.projectId === input.projectId &&
          pullRequest.externalId === input.reviewId
        ) {
          matches.push({ runId: run.id, generation });
        }
      }
    }
    return matches.length === 1 ? matches[0] ?? null : null;
  }

  const matchingRun = projectRuns.find(
    (run) => input.headSha !== undefined && run.headSha === input.headSha,
  );
  return matchingRun
    ? { runId: matchingRun.id, generation: matchingRun.generation }
    : null;
}

type LandingProofFields = {
  targetRef?: string;
  landingFiles?: LandingProofFile[];
  attestedFiles?: LandingProofFile[];
  landingBundleSha?: string;
  attestedBundleSha?: string;
};

type SpecBundleFiles = {
  files: LandingProofFile[];
  scannedFiles: ScannedSpecFile[];
  bundleSha: string;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function firstDefined(...values: unknown[]): unknown {
  return values.find((value) => value !== undefined);
}

function withAgentGatewayRouting<T extends { definition: { nodes: unknown[] } }>(
  template: T,
  routing: {
    gatewayRoute?: string;
    wireApi?: 'responses' | 'chat';
    reviewerGatewayRoute?: string;
  },
): T {
  const definition = template.definition;
  const nodes = definition.nodes.map((node) => {
    const record = node as Record<string, unknown>;
    const isReviewerTask =
      record.kind === 'agent' &&
      (record.key === 'cross_review' || record.readOnly === true);
    const gatewayRoute =
      (isReviewerTask ? routing.reviewerGatewayRoute : routing.gatewayRoute) ||
      routing.gatewayRoute;
    return {
      ...record,
      ...(gatewayRoute ? { gatewayRoute } : {}),
      ...(routing.wireApi ? { wireApi: routing.wireApi } : {}),
    };
  });
  return {
    ...template,
    definition: { ...definition, nodes },
  } as T;
}

function applyGatewayRoutingToTaskInputs(
  tasks: Array<{ kind: string; nodeKey: string; input: Record<string, unknown> }>,
  routing: {
    gatewayRoute?: string;
    wireApi?: 'responses' | 'chat';
    reviewerGatewayRoute?: string;
  },
): void {
  for (const task of tasks) {
    if (task.kind !== 'agent') continue;
    const isReviewerTask =
      task.nodeKey === 'cross_review' || task.input.readOnly === true;
    const gatewayRoute =
      (isReviewerTask ? routing.reviewerGatewayRoute : routing.gatewayRoute) ||
      routing.gatewayRoute;
    if (gatewayRoute) task.input.gatewayRoute = gatewayRoute;
    if (routing.wireApi) task.input.wireApi = routing.wireApi;
  }
}

function normalizeLandingProofFiles(value: unknown): LandingProofFile[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.map((file) => {
    const record = asRecord(file);
    return {
      path: typeof record?.path === 'string' ? record.path : '',
      sha256: typeof record?.sha256 === 'string' ? record.sha256 : '',
    };
  });
}

function normalizeLandingProofFields(value: unknown): LandingProofFields {
  const record = asRecord(value) ?? {};
  const landingFiles = normalizeLandingProofFiles(record.landingFiles);
  const attestedFiles = normalizeLandingProofFiles(record.attestedFiles);
  return {
    targetRef: typeof record.targetRef === 'string' ? record.targetRef : undefined,
    ...(landingFiles ? { landingFiles } : {}),
    ...(attestedFiles ? { attestedFiles } : {}),
    landingBundleSha:
      typeof record.landingBundleSha === 'string' ? record.landingBundleSha : undefined,
    attestedBundleSha:
      typeof record.attestedBundleSha === 'string' ? record.attestedBundleSha : undefined,
  };
}

function normalizeLandingText(content: string): string {
  return content.replace(/\r\n/g, '\n');
}

function sha256Text(content: string): string {
  return crypto.createHash('sha256').update(content).digest('hex');
}

function toLandingProofFiles(
  changeKey: string,
  scannedFiles: readonly ScannedSpecFile[],
): LandingProofFile[] {
  const prefix = `openspec/changes/${changeKey}/`;
  return scannedFiles.map((file) => ({
    path: `${prefix}${file.relativePath}`,
    sha256: sha256Text(file.content),
  }));
}

function readStoredSpecBundleFiles(spec: {
  changeKey: string;
  bundleSha: string;
  bundleUri: string;
}): SpecBundleFiles | null {
  if (!spec.bundleUri.startsWith('file://')) return null;
  try {
    const bundlePath = fileURLToPath(spec.bundleUri);
    const parsed = asRecord(JSON.parse(fs.readFileSync(bundlePath, 'utf8')));
    const rawFiles = parsed?.files;
    if (!Array.isArray(rawFiles)) return null;
    const scannedFiles: ScannedSpecFile[] = rawFiles.map((file) => {
      const record = asRecord(file) ?? {};
      const relativePath = typeof record.path === 'string' ? record.path : '';
      const content = normalizeLandingText(
        typeof record.content === 'string' ? record.content : '',
      );
      return {
        relativePath,
        content,
        sizeBytes: Buffer.byteLength(content, 'utf8'),
      };
    });
    return {
      files: toLandingProofFiles(spec.changeKey, scannedFiles),
      scannedFiles,
      bundleSha: spec.bundleSha,
    };
  } catch {
    return null;
  }
}

function readGitSpecBundleFiles(
  repoRoot: string | undefined,
  commitSha: string,
  changeKey: string,
): SpecBundleFiles | null {
  if (!repoRoot || !GitOidSchema.safeParse(commitSha).success) return null;
  const prefix = `openspec/changes/${changeKey}/`;
  try {
    execFileSync('git', ['-C', repoRoot, 'cat-file', '-e', `${commitSha}^{commit}`], {
      stdio: ['ignore', 'ignore', 'ignore'],
    });
    const paths = execFileSync(
      'git',
      ['-C', repoRoot, 'ls-tree', '-r', '-z', '--name-only', commitSha, '--', prefix],
      { stdio: ['ignore', 'pipe', 'ignore'] },
    )
      .toString('utf8')
      .split('\0')
      .filter(Boolean);
    const scannedFiles: ScannedSpecFile[] = paths.map((filePath) => {
      const content = normalizeLandingText(
        execFileSync('git', ['-C', repoRoot, 'show', `${commitSha}:${filePath}`], {
          stdio: ['ignore', 'pipe', 'ignore'],
          encoding: 'utf8',
          maxBuffer: 6 * 1024 * 1024,
        }),
      );
      return {
        relativePath: filePath.slice(prefix.length),
        content,
        sizeBytes: Buffer.byteLength(content, 'utf8'),
      };
    });
    return {
      files: toLandingProofFiles(changeKey, scannedFiles),
      scannedFiles,
      bundleSha: computeBundleShaOverFiles(changeKey, scannedFiles),
    };
  } catch {
    return null;
  }
}

function chooseSpecBundleFiles(
  preferred: SpecBundleFiles | null,
  fallback: SpecBundleFiles | null,
): SpecBundleFiles | null {
  if (preferred && preferred.files.length > 0) return preferred;
  if (fallback && fallback.files.length > 0) return fallback;
  return preferred ?? fallback;
}

async function resolveSpecLandingProofInput(input: {
  event: ForgeEvent;
  intake: IssueIntakeRow;
  project: ProjectRecord;
  adapter: GitForgeAdapter;
  attestedSpec: StoredSpecRevision | null;
  landingSpec: StoredSpecRevision;
  rawWebhookPayload?: unknown;
  attestedHeadSha?: string;
}): Promise<{ proof: VerifySpecLandingProofInput; source: string }> {
  const repo = {
    forgeKind: input.event.forgeKind,
    instance: input.event.instance,
    id: input.event.repoId,
  };
  const rawPayload = asRecord(input.rawWebhookPayload) ?? {};
  const eventRecord = input.event as unknown as Record<string, unknown>;
  const eventProof = normalizeLandingProofFields(
    firstDefined(
      rawPayload.landingProof,
      rawPayload.specLandingProof,
      rawPayload.landingProofPayload,
      eventRecord.landingProof,
      eventRecord.specLandingProof,
      eventRecord.landingProofPayload,
    ),
  );
  const rawTopLevelProof = normalizeLandingProofFields(rawPayload);
  const metadata = asRecord(input.intake.metadata) ?? {};
  const metadataProof = normalizeLandingProofFields(
    firstDefined(metadata.landingProof, metadata.specLandingProof),
  );
  const attestedProof = normalizeLandingProofFields(
    firstDefined(metadata.attestedLandingProof, metadata.attestedProof),
  );

  const capabilities = typeof input.adapter.capabilities === 'function'
    ? await input.adapter.capabilities(repo).catch(() => ({}))
    : {};
  const expectedTargetRef = `refs/heads/${input.project.defaultBranch}`;
  const remoteLandingSha = typeof input.adapter.readRef === 'function'
    ? await input.adapter.readRef(repo, expectedTargetRef).catch(() => null)
    : null;
  const landingCommitSha =
    remoteLandingSha && GitOidSchema.safeParse(remoteLandingSha).success
      ? remoteLandingSha
      : input.event.headSha ?? input.event.targetRef ?? '';
  const metadataAttestedHeadSha =
    typeof metadata.authoringHeadSha === 'string'
      ? metadata.authoringHeadSha
      : undefined;
  const attestedCommitSha =
    input.attestedHeadSha ?? metadataAttestedHeadSha ?? landingCommitSha;

  const gitAttested = readGitSpecBundleFiles(
    input.project.localRepoPath,
    attestedCommitSha,
    input.intake.reservedChangeKey,
  );
  const storedAttested =
    readStoredSpecBundleFiles(input.attestedSpec ?? input.landingSpec) ??
    readStoredSpecBundleFiles(input.landingSpec);
  const gitLanding = readGitSpecBundleFiles(
    input.project.localRepoPath,
    landingCommitSha,
    input.intake.reservedChangeKey,
  );
  const storedLanding = readStoredSpecBundleFiles(input.landingSpec);
  const attestedBundles = chooseSpecBundleFiles(gitAttested, storedAttested);
  const landingBundles = chooseSpecBundleFiles(gitLanding, storedLanding);

  const explicitLandingFiles = firstDefined(
    eventProof.landingFiles,
    rawTopLevelProof.landingFiles,
    metadataProof.landingFiles,
  );
  const explicitAttestedFiles = firstDefined(
    eventProof.attestedFiles,
    rawTopLevelProof.attestedFiles,
    attestedProof.attestedFiles,
    metadataProof.attestedFiles,
  );
  const attestedFiles =
    normalizeLandingProofFiles(explicitAttestedFiles) ??
    attestedBundles?.files ??
    [];
  const landingFiles =
    normalizeLandingProofFiles(explicitLandingFiles) ??
    (firstDefined(
      eventProof.landingBundleSha,
      rawTopLevelProof.landingBundleSha,
      metadataProof.landingBundleSha,
    ) !== undefined
      ? attestedFiles
      : landingBundles?.files ?? attestedFiles);
  const landingBundleSha =
    firstDefined(
      eventProof.landingBundleSha,
      rawTopLevelProof.landingBundleSha,
      metadataProof.landingBundleSha,
    ) ??
    landingBundles?.bundleSha ??
    input.event.payloadSha ??
    '';
  const attestedBundleSha =
    firstDefined(
      eventProof.attestedBundleSha,
      rawTopLevelProof.attestedBundleSha,
      attestedProof.attestedBundleSha,
      metadataProof.attestedBundleSha,
    ) ??
    attestedBundles?.bundleSha ??
    '';

  const source = [
    explicitLandingFiles !== undefined || firstDefined(
      eventProof.landingBundleSha,
      rawTopLevelProof.landingBundleSha,
      metadataProof.landingBundleSha,
    ) !== undefined
      ? 'webhook'
      : null,
    explicitAttestedFiles !== undefined || firstDefined(
      eventProof.attestedBundleSha,
      rawTopLevelProof.attestedBundleSha,
      attestedProof.attestedBundleSha,
      metadataProof.attestedBundleSha,
    ) !== undefined
      ? 'attestation'
      : null,
    gitLanding ? 'git' : null,
    landingBundles ? 'bundle' : null,
  ].filter(Boolean).join('+') || 'unavailable';

  return {
    proof: {
      capabilities,
      targetRef:
        (input.event.targetRef ?? eventProof.targetRef ?? expectedTargetRef) as string,
      defaultBranch: input.project.defaultBranch,
      reservedChangeKey: input.intake.reservedChangeKey,
      landingFiles,
      attestedFiles,
      landingBundleSha: String(landingBundleSha),
      attestedBundleSha: String(attestedBundleSha),
    },
    source,
  };
}

function timingSafeTokenEqual(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function inferGitHubWebhookEventHeader(rawBody: string): string | undefined {
  try {
    const payload = JSON.parse(rawBody) as {
      action?: string;
      ref?: unknown;
      after?: unknown;
      pull_request?: unknown;
      issue?: { pull_request?: unknown };
      comment?: unknown;
      review?: unknown;
    };
    if (payload.pull_request) return 'pull_request';
    if (payload.review) return 'pull_request_review';
    if (payload.comment && payload.issue?.pull_request) {
      return 'pull_request_review_comment';
    }
    if (payload.comment && payload.issue) return 'issue_comment';
    if (payload.issue) return 'issues';
    if (typeof payload.ref === 'string' && 'after' in payload) return 'push';
    return undefined;
  } catch {
    return undefined;
  }
}

const BUILTIN_WORKFLOWS: WorkflowDefinition[] = [
  {
    slug: 'standard-feature',
    version: 1,
    name: 'Standard Feature Delivery',
    description: 'OpenSpec -> Isolated Implementation -> Offline Verify -> Human Approval -> Exact-SHA PR/MR',
    nodes: [
      { key: 'implement', kind: 'agent', backend: 'claude-code', modelRoute: 'coding-primary', network: 'gateway-only', timeoutSeconds: 900 },
      { key: 'verify', kind: 'script', network: 'none', commands: ['pnpm typecheck', 'pnpm test'], immutablePaths: ['.github/workflows/**', '.gitlab-ci.yml'], timeoutSeconds: 300 },
      { key: 'review_gate', kind: 'human_gate', approverPolicy: 'codeowners_or_operator' },
      { key: 'publish', kind: 'system', action: 'publish_pr' },
    ],
    edges: [
      { from: 'implement', to: 'verify', kind: 'success', maxLoops: 0 },
      { from: 'verify', to: 'implement', kind: 'failure_loop', maxLoops: 2 },
      { from: 'verify', to: 'review_gate', kind: 'success', maxLoops: 0 },
      { from: 'review_gate', to: 'publish', kind: 'success', maxLoops: 0 },
    ],
  },
  {
    slug: 'targeted-bugfix',
    version: 1,
    name: 'Targeted Bugfix (Red-to-Green)',
    description: 'Failing reproduction test first -> Fix -> Offline Verify -> Approval -> PR/MR',
    nodes: [
      { key: 'reproduce_and_fix', kind: 'agent', backend: 'claude-code', modelRoute: 'coding-primary', network: 'gateway-only', timeoutSeconds: 900 },
      { key: 'verify_regression', kind: 'script', network: 'none', commands: ['pnpm test'], timeoutSeconds: 300 },
      { key: 'review_gate', kind: 'human_gate', approverPolicy: 'codeowners_or_operator' },
      { key: 'publish', kind: 'system', action: 'publish_pr' },
    ],
    edges: [
      { from: 'reproduce_and_fix', to: 'verify_regression', kind: 'success', maxLoops: 0 },
      { from: 'verify_regression', to: 'reproduce_and_fix', kind: 'failure_loop', maxLoops: 2 },
      { from: 'verify_regression', to: 'review_gate', kind: 'success', maxLoops: 0 },
      { from: 'review_gate', to: 'publish', kind: 'success', maxLoops: 0 },
    ],
  },
  {
    slug: 'test-backfill',
    version: 1,
    name: 'Test Backfill (Strict Source Guard)',
    description: 'Generate unit tests only; fail closed if production source paths are modified',
    nodes: [
      { key: 'write_tests', kind: 'agent', backend: 'codex', modelRoute: 'coding-primary', network: 'gateway-only', allowedWriteGlobs: ['tests/**', '**/*.test.*', '**/*.spec.*'], timeoutSeconds: 600 },
      { key: 'verify_tests', kind: 'script', network: 'none', commands: ['pnpm test'], timeoutSeconds: 300 },
      { key: 'review_gate', kind: 'human_gate', approverPolicy: 'codeowners_or_operator' },
      { key: 'publish', kind: 'system', action: 'publish_pr' },
    ],
    edges: [
      { from: 'write_tests', to: 'verify_tests', kind: 'success', maxLoops: 0 },
      { from: 'verify_tests', to: 'write_tests', kind: 'failure_loop', maxLoops: 2 },
      { from: 'verify_tests', to: 'review_gate', kind: 'success', maxLoops: 0 },
      { from: 'review_gate', to: 'publish', kind: 'success', maxLoops: 0 },
    ],
  },
  {
    slug: 'mechanical-migration',
    version: 1,
    name: 'Mechanical API / Framework Migration',
    description: 'High-throughput deterministic migration with build and test gates',
    nodes: [
      { key: 'migrate', kind: 'agent', backend: 'codex', modelRoute: 'migration-fast', network: 'gateway-only', timeoutSeconds: 600 },
      { key: 'verify_build', kind: 'script', network: 'none', commands: ['pnpm typecheck', 'pnpm test', 'pnpm build'], timeoutSeconds: 300 },
      { key: 'review_gate', kind: 'human_gate', approverPolicy: 'codeowners_or_operator' },
      { key: 'publish', kind: 'system', action: 'publish_pr' },
    ],
    edges: [
      { from: 'migrate', to: 'verify_build', kind: 'success', maxLoops: 0 },
      { from: 'verify_build', to: 'migrate', kind: 'failure_loop', maxLoops: 2 },
      { from: 'verify_build', to: 'review_gate', kind: 'success', maxLoops: 0 },
      { from: 'review_gate', to: 'publish', kind: 'success', maxLoops: 0 },
    ],
  },
  {
    slug: 'cross-model-hardening',
    version: 1,
    name: 'Cross-Model Adversarial Hardening',
    description: 'Implement with Backend A -> Offline Verify -> Read-Only Cross-Review with Backend B -> Human Gate -> PR/MR',
    nodes: [
      { key: 'implement', kind: 'agent', backend: 'claude-code', modelRoute: 'coding-primary', network: 'gateway-only', timeoutSeconds: 900 },
      { key: 'verify', kind: 'script', network: 'none', commands: ['pnpm typecheck', 'pnpm test'], timeoutSeconds: 300 },
      { key: 'cross_review', kind: 'agent', backend: 'codex', modelRoute: 'review-independent', network: 'gateway-only', readOnly: true, timeoutSeconds: 300 },
      { key: 'review_gate', kind: 'human_gate', approverPolicy: 'codeowners_or_operator' },
      { key: 'publish', kind: 'system', action: 'publish_pr' },
    ],
    edges: [
      { from: 'implement', to: 'verify', kind: 'success', maxLoops: 0 },
      { from: 'verify', to: 'implement', kind: 'failure_loop', maxLoops: 2 },
      { from: 'verify', to: 'cross_review', kind: 'success', maxLoops: 0 },
      { from: 'cross_review', to: 'implement', kind: 'failure_loop', maxLoops: 1 },
      { from: 'cross_review', to: 'review_gate', kind: 'success', maxLoops: 0 },
      { from: 'review_gate', to: 'publish', kind: 'success', maxLoops: 0 },
    ],
  },
  {
    slug: 'compose-demo',
    version: 1,
    name: 'Local Compose Demo (Deterministic Sandbox + Offline Test)',
    description: 'Zero-API-key end-to-end demo: deterministic gateway-only sandbox -> offline --network=none node --test -> human approval -> real Gitea PR',
    nodes: [
      { key: 'implement', kind: 'agent', backend: 'demo', modelRoute: 'demo-local', network: 'gateway-only', timeoutSeconds: 180 },
      { key: 'verify', kind: 'script', network: 'none', commands: ['node --test tests/health.test.mjs'], immutablePaths: ['.github/workflows/**', '.gitlab-ci.yml'], timeoutSeconds: 120 },
      { key: 'review_gate', kind: 'human_gate', approverPolicy: 'codeowners_or_operator' },
      { key: 'publish', kind: 'system', action: 'publish_pr' },
    ],
    edges: [
      { from: 'implement', to: 'verify', kind: 'success', maxLoops: 0 },
      { from: 'verify', to: 'implement', kind: 'failure_loop', maxLoops: 2 },
      { from: 'verify', to: 'review_gate', kind: 'success', maxLoops: 0 },
      { from: 'review_gate', to: 'publish', kind: 'success', maxLoops: 0 },
    ],
  },
  ISSUE_TRIAGE_TO_SPEC_BUG_TEMPLATE,
  ISSUE_TRIAGE_TO_SPEC_FEATURE_TEMPLATE,
];

function buildDefaultAttestor(): Attestor {
  const keyId = process.env.ATTESTATION_KEY_ID ?? 'local-dev-v1';
  if (process.env.ATTESTATION_MODE === 'kms') {
    const pubPem = process.env.ATTESTATION_PUBLIC_KEY_PEM;
    if (!pubPem) {
      throw new Error('ATTESTATION_MODE=kms requires ATTESTATION_PUBLIC_KEY_PEM');
    }
    const signer =
      process.env.VAULT_ADDR && process.env.VAULT_TOKEN
        ? createVaultTransitSigner({
            vaultAddr: process.env.VAULT_ADDR,
            vaultToken: process.env.VAULT_TOKEN,
            mountPath: process.env.VAULT_TRANSIT_MOUNT ?? 'transit',
          })
        : createLocalEcdsaSigner({
            [keyId]: process.env.ATTESTATION_PRIVATE_KEY_PEM ?? '',
          });
    return new EcdsaKmsAttestor({
      activeKeyId: keyId,
      publicKeys: { [keyId]: pubPem },
      signer,
    });
  }
  const hmacSecret = process.env.ATTESTATION_HMAC_SECRET ?? 'dev-only-hmac-key-replace-in-prod';
  return new HmacKeyringAttestor(keyId, { [keyId]: hmacSecret });
}

export function buildControlPlaneApp(options: ControlPlaneOptions = {}): ControlPlaneApp {
  const configuredAuthMode = process.env.AUTH_MODE;
  const authMode =
    options.authMode ??
    (configuredAuthMode === 'oidc' || configuredAuthMode === 'local'
      ? configuredAuthMode
      : 'dev');
  if (
    process.env.NODE_ENV === 'production' &&
    authMode === 'dev' &&
    options.allowInsecureDevInProd !== true
  ) {
    throw new Error('AUTH_MODE=dev is not allowed when NODE_ENV=production');
  }
  const workerAuthToken = options.workerAuthToken ?? process.env.WORKER_AUTH_TOKEN;
  const enforceSod =
    options.enforceSegregationOfDuties ?? process.env.ENFORCE_SEGREGATION_OF_DUTIES === 'true';
  const objectStoreRoot =
    options.objectStoreRoot ?? path.resolve(process.env.OBJECT_STORE_ROOT ?? './.local-objects');
  const objectStore = options.objectStore ?? createObjectStoreFromEnv(objectStoreRoot);
  const secretResolver = options.secretResolver ?? new DefaultSecretResolver();
  const pgPool =
    options.pool ??
    (process.env.DATABASE_URL && process.env.VITEST !== 'true'
      ? createDbPool(process.env.DATABASE_URL)
      : undefined);
  const pgRepo = pgPool ? new PgIssueOrchestrationRepository(pgPool) : null;
  const specStore = options.specStore ?? (pgPool ? new PgSpecStore(pgPool) : new InMemorySpecStore());
  const issueIntakeRepository =
    options.issueIntakeRepository ?? createIssueIntakeRepository(pgPool);
  const productRepository =
    options.productRepository ?? createProductRepository(pgPool);
  const requirementRepository: RequirementRepository = pgPool
    ? new PgRequirementRepository(pgPool)
    : new InMemoryRequirementRepository();
  const deliveryPlanRepository: DeliveryPlanRepository = pgPool
    ? new PgDeliveryPlanRepository(pgPool)
    : new InMemoryDeliveryPlanRepository();
  const accountRepository =
    options.accountRepository ?? createAccountRepository(pgPool);
  const oidcStateStorage = createOidcStateStorage(pgPool);
  const resolveTokenForProject = async (proj: ProjectRecord): Promise<string> => {
    if (proj.forgeSecretRef) {
      const resolved = await secretResolver.resolve(proj.forgeSecretRef);
      if (!resolved.trim()) {
        throw new Error(
          `Forge secret reference resolved to an empty token for project ${proj.id} (fail-closed)`,
        );
      }
      return resolved;
    }
    return process.env[`${proj.forgeKind.toUpperCase()}_TOKEN`] ?? '';
  };
  const specSync = new SpecSyncService(specStore, objectStoreRoot, {
    mirrorRoot: process.env.MIRROR_ROOT,
    resolveToken: resolveTokenForProject,
  });
  const memScheduler = options.scheduler ?? new DagSchedulerEngine();
  const orchestrator = new ControlPlaneOrchestrator(memScheduler, pgRepo, BUILTIN_WORKFLOWS);
  const attestor = options.attestor ?? buildDefaultAttestor();
  const publisher = new TrustedEvidenceAndPublisher(attestor, { objectStore, pgRepo });
  const webhookSecrets = options.webhookSecrets ?? {};
  const processedWebhookDeliveries = new Set<string>();

  const metrics = new ControlPlaneMetrics();
  const tokenBudgetTracker = new TokenBudgetTracker({ pgPool });
  const runLogStore = new PersistentRunLogStore(
    objectStore,
    objectStore.kind === 'filesystem'
      ? {
          resolveObjectUri: (key) => `file://${path.resolve(objectStoreRoot, key)}`,
        }
      : {},
  );
  const dailyTokenBudgets = new Map<string, number>();
  const oidcSessionIdentities = new Map<string, VerifiedIdentity>();
  const traceContexts = new WeakMap<object, TraceContext>();
  const requestStartedAt = new WeakMap<object, bigint>();

  const reapExpiredLeasesInternal = async (): Promise<LeaseReapResult> => {
    const out = await orchestrator.reapExpiredLeases();
    metrics.incrementLeaseReaps(out.reapedTaskIds.length + out.pgReaped);
    return out;
  };

  const app = Object.assign(
    Fastify({ logger: options.logger ?? false, routerOptions: { maxParamLength: 1024 } }),
    { reapExpiredLeasesInternal },
  );
  const verifiedIdentities = new WeakMap<object, VerifiedIdentity>();
  const requestAuth = new WeakMap<
    object,
    {
      identity: VerifiedIdentity;
      method: 'session' | 'pat' | 'oidc' | 'dev';
      userId?: string;
      sessionId?: string;
      tokenId?: string;
      membershipRole?: AccountRole;
      user?: UserAccount;
    }
  >();
  const eventBus = new EventEmitter();
  eventBus.setMaxListeners(200);

  function emitOrgEvent(orgId: string, type: string, payload: Record<string, unknown>): void {
    eventBus.emit(`org:${orgId}`, { type, payload, timestamp: new Date().toISOString() });
  }

  async function resolveDailyTokenBudget(orgId: string): Promise<number | undefined> {
    if (!pgPool) return dailyTokenBudgets.get(orgId);
    return withOrgTransaction(pgPool, orgId, async (client) => {
      const result = await client.query<{ dailyTokenBudget: string | null }>(
        `SELECT COALESCE(
           org_settings.settings->'engineeringCapacityPolicy'->>'dailyTokenBudget',
           org_settings.settings->>'dailyTokenBudget'
         ) AS "dailyTokenBudget"
         FROM org_settings
         WHERE org_id = $1`,
        [orgId],
      );
      const value = Number(result.rows[0]?.dailyTokenBudget);
      return Number.isSafeInteger(value) && value > 0 ? value : undefined;
    });
  }

  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    const raw = typeof body === 'string' ? body : body.toString('utf8');
    try {
      const parsed = raw ? JSON.parse(raw) : {};
      done(null, { __rawBody: raw, __parsed: parsed });
    } catch (err) {
      done(err as Error);
    }
  });

  function unwrapBody<T>(reqBody: unknown): T {
    if (reqBody && typeof reqBody === 'object' && '__parsed' in reqBody) {
      return (reqBody as { __parsed: T }).__parsed;
    }
    return reqBody as T;
  }

  function rawBodyOf(reqBody: unknown): string {
    if (reqBody && typeof reqBody === 'object' && '__rawBody' in reqBody) {
      return (reqBody as { __rawBody: string }).__rawBody;
    }
    return JSON.stringify(reqBody ?? {});
  }

  app.addHook('onRequest', async (request, reply) => {
    const traceContext = resolveTraceContext(request.headers.traceparent);
    traceContexts.set(request, traceContext);
    requestStartedAt.set(request, process.hrtime.bigint());
    reply.header('traceparent', traceContext.traceparent);
  });

  app.addHook('onSend', async (request, reply, payload) => {
    const traceContext = traceContexts.get(request) ?? resolveTraceContext(request.headers.traceparent);
    const startedAt = requestStartedAt.get(request);
    const durationMs = startedAt === undefined
      ? 0
      : Number(process.hrtime.bigint() - startedAt) / 1_000_000;
    metrics.recordHttpRequest(request.method, reply.statusCode, durationMs);
    reply.header('traceparent', traceContext.traceparent);
    return payload;
  });

  const resolveProjectToken = async (
    forgeKind: ForgeKind,
    repo: { instance: string; id: string },
    fallbackEnvVar: string,
  ): Promise<string> => {
    const proj = await specStore.findProjectByForgeRepo(forgeKind, repo.instance, repo.id).catch(() => null);
    if (proj?.forgeSecretRef) {
      const resolved = await secretResolver.resolve(proj.forgeSecretRef);
      if (!resolved.trim()) {
        throw new Error(
          `Forge secret reference resolved to an empty token for project ${proj.id} (fail-closed)`,
        );
      }
      return resolved;
    }
    return process.env[fallbackEnvVar] ?? '';
  };

  const bundleResolver = (uri: string, expectedSha256?: string) =>
    objectStore.getBytes(uri, expectedSha256);
  const forgeRegistry = new GitForgeRegistry()
    .register(
      new GitHubForgeAdapter(
        'github',
        (repo) => resolveProjectToken('github', repo, 'GITHUB_TOKEN'),
        undefined,
        bundleResolver,
      ),
    )
    .register(
      new GitHubForgeAdapter(
        'ghe',
        (repo) => resolveProjectToken('ghe', repo, 'GHE_TOKEN'),
        undefined,
        bundleResolver,
      ),
    )
    .register(
      new GitLabForgeAdapter(
        (repo) => resolveProjectToken('gitlab', repo, 'GITLAB_TOKEN'),
        undefined,
        bundleResolver,
      ),
    )
    .register(
      new GiteaForgeAdapter(
        (repo) => resolveProjectToken('gitea', repo, 'GITEA_TOKEN'),
        undefined,
        bundleResolver,
      ),
    );
  for (const custom of options.forgeAdapters ?? []) {
    forgeRegistry.register(custom);
  }

  app.addHook('onRequest', async (request, reply) => {
    const url = request.url;
    const requestPath = url.split('?')[0] ?? url;
    if (
      url === '/healthz' ||
      url === '/metrics' ||
      url.startsWith('/api/v1/webhooks/') ||
      !url.startsWith('/api/')
    ) {
      return;
    }

    const publicAuthPaths = new Set([
      '/api/v1/auth/status',
      '/api/v1/auth/setup',
      '/api/v1/auth/login',
      '/api/v1/auth/logout',
      '/api/v1/auth/oidc/login',
      '/api/v1/auth/oidc/callback',
    ]);
    if (publicAuthPaths.has(requestPath)) {
      return;
    }

    if (url.startsWith('/api/v1/worker/')) {
      if (authMode !== 'dev' || workerAuthToken) {
        if (!workerAuthToken) {
          return reply.code(401).send({
            error: 'worker_auth_not_configured',
            message: 'WORKER_AUTH_TOKEN must be configured for protected worker endpoints.',
          });
        }
        const auth = request.headers.authorization;
        if (!auth || !auth.startsWith('Bearer ')) {
          return reply.code(401).send({
            error: 'worker_unauthorized',
            message: 'Worker Bearer token required.',
          });
        }
        if (!timingSafeTokenEqual(auth.slice(7).trim(), workerAuthToken)) {
          return reply.code(401).send({
            error: 'worker_unauthorized',
            message: 'Invalid worker Bearer token.',
          });
        }
      }
      return;
    }

    const authorization = request.headers.authorization;
    const bearerToken = authorization?.startsWith('Bearer ')
      ? authorization.slice(7).trim()
      : null;
    const sessionToken = getSessionTokenFromCookieHeader(request.headers.cookie);

    let authenticated:
      | {
          identity: VerifiedIdentity;
          method: 'session' | 'pat' | 'oidc' | 'dev';
          userId?: string;
          sessionId?: string;
          tokenId?: string;
          membershipRole?: AccountRole;
          user?: UserAccount;
        }
      | undefined;

    try {
      if (bearerToken?.startsWith(PERSONAL_ACCESS_TOKEN_PREFIX)) {
        const lookup = await accountRepository.findApiTokenByHash(
          hashPersonalAccessToken(bearerToken),
        );
        const membership = lookup
          ? await accountRepository.getMember(lookup.token.orgId, lookup.token.userId)
          : null;
        if (!lookup || !membership) {
          return reply.code(401).send({
            error: 'invalid_personal_access_token',
            message: 'Personal access token is invalid, expired, or revoked.',
          });
        }
        await accountRepository.markApiTokenUsed(lookup.token.orgId, lookup.token.id);
        const effectiveRole = lowestAccountRole(lookup.token.role, membership.role);
        authenticated = {
          identity: {
            subject: lookup.user.email,
            orgId: lookup.token.orgId,
            roles: [mapAccountRoleToEnterpriseRole(effectiveRole)],
            groups: [effectiveRole],
          },
          method: 'pat',
          userId: lookup.user.id,
          tokenId: lookup.token.id,
          membershipRole: effectiveRole,
          user: lookup.user,
        };
      } else if (bearerToken && authMode === 'oidc') {
        if (!options.oidcConfig) {
          return reply.code(401).send({
            error: 'oidc_verifier_not_configured',
            message: 'OIDC verification key/issuer must be configured when AUTH_MODE=oidc.',
          });
        }
        const identity = await verifyOidcBearerTokenAsync(bearerToken, options.oidcConfig);
        authenticated = {
          identity,
          method: 'oidc',
        };
      } else if (sessionToken) {
        const sessionLookup = await accountRepository.findSessionByTokenHash(
          hashSessionToken(sessionToken),
        );
        const membership = sessionLookup?.session.activeOrgId
          ? await accountRepository.getMember(
              sessionLookup.session.activeOrgId,
              sessionLookup.session.userId,
            )
          : null;
        if (!sessionLookup || !membership || sessionLookup.user.status !== 'active') {
          return reply.code(401).send({
            error: 'invalid_session',
            message: 'Session cookie is invalid, expired, or revoked.',
          });
        }
        await accountRepository.touchSession(sessionLookup.session.id);
        const oidcSessionIdentity = oidcSessionIdentities.get(hashSessionToken(sessionToken));
        const linkedOidcSubject = authMode === 'oidc' && options.oidcConfig
          ? await accountRepository.findOidcSubject(sessionLookup.user.id, options.oidcConfig.issuer)
          : null;
        authenticated = {
          identity: {
            subject: linkedOidcSubject ?? sessionLookup.user.email,
            orgId: sessionLookup.session.activeOrgId!,
            roles: oidcSessionIdentity?.orgId === sessionLookup.session.activeOrgId
              ? oidcSessionIdentity.roles
              : [mapAccountRoleToEnterpriseRole(membership.role)],
            groups: [membership.role],
          },
          method: 'session',
          userId: sessionLookup.user.id,
          sessionId: sessionLookup.session.id,
          membershipRole: membership.role,
          user: sessionLookup.user,
        };
      } else if (bearerToken) {
        return reply.code(401).send({
          error: 'unauthorized',
          message: authMode === 'oidc'
            ? 'OIDC Bearer token or org-bound PAT/session is required (no default org fallback).'
            : 'A valid session cookie or personal access token is required.',
        });
      } else if (authMode === 'local') {
        return reply.code(401).send({
          error: 'unauthorized',
          message: 'A valid session cookie or personal access token is required.',
        });
      } else if (authMode === 'dev') {
        authenticated = {
          identity: {
            subject: 'dev-operator@local',
            orgId: DEFAULT_ORG_ID,
            roles: ['viewer', 'operator', 'approver', 'org_admin'],
            groups: ['dev-local'],
          },
          method: 'dev',
        };
      } else {
        return reply.code(401).send({
          error: 'unauthorized',
          message: 'A valid session cookie, personal access token, or OIDC token is required.',
        });
      }
    } catch (err) {
      return reply.code(401).send({
        error: authMode === 'oidc' ? 'invalid_oidc_token' : 'unauthorized',
        message: err instanceof Error ? err.message : 'Authentication failed',
      });
    }

    verifiedIdentities.set(request, authenticated.identity);
    requestAuth.set(request, authenticated);

    const isAccountRoute =
      requestPath.startsWith('/api/v1/auth/') ||
      requestPath.startsWith('/api/v1/org/members');
    if (
      request.method !== 'GET' &&
      authenticated.method !== 'dev' &&
      !isAccountRoute
    ) {
      const identity = authenticated.identity;
      const isApprovalRoute =
        /^\/api\/v1\/runs\/[^/]+\/(approve|reject|request-changes)$/.test(requestPath);
      const isReviewerMutationRoute =
        (request.method === 'POST' &&
          /^\/api\/v1\/runs\/[^/]+\/comments$/.test(requestPath)) ||
        (request.method === 'POST' &&
          /^\/api\/v1\/projects\/[^/]+\/issue-intakes\/[^/]+\/(clarify|revise-spec)$/.test(
            requestPath,
          )) ||
        (request.method === 'POST' &&
          /^\/api\/v1\/requirements\/[^/]+\/(?:snapshots\/[^/]+\/)?(?:confirm|preview-token|context-token)$/.test(
            requestPath,
          )) ||
        (request.method === 'POST' &&
          /^\/api\/v1\/requirements\/[^/]+\/comments$/.test(requestPath)) ||
        (['PATCH', 'DELETE'].includes(request.method) &&
          /^\/api\/v1\/requirements\/[^/]+\/comments\/[^/]+$/.test(requestPath)) ||
        (['POST', 'PATCH'].includes(request.method) &&
          /^\/api\/v1\/requirements\/[^/]+\/defects(?:\/[^/]+)?$/.test(requestPath)) ||
        (request.method === 'POST' &&
          /^\/api\/v1\/requirements\/[^/]+\/defects\/[^/]+\/(?:comments|attachments)$/.test(
            requestPath,
          ));
      const isAdminRoute = url.startsWith('/api/v1/admin/');
      const isCapacityAdminRoute =
        (request.method === 'PUT' && requestPath === '/api/v1/capacity/policy') ||
        (request.method === 'DELETE' &&
          /^\/api\/v1\/capacity\/locks\/[^/]+$/.test(requestPath));
      if (isAdminRoute && !hasRequiredRole(identity, 'org_admin')) {
        return reply.code(403).send({ error: 'admin_role_required', message: 'Admin RBAC role required.' });
      }
      if (isCapacityAdminRoute && !hasRequiredRole(identity, 'org_admin')) {
        return reply.code(403).send({
          error: 'org_admin_role_required',
          message: 'Organization admin RBAC role required.',
        });
      }
      if (isApprovalRoute && !hasRequiredRole(identity, 'approver')) {
        return reply.code(403).send({ error: 'approver_role_required', message: 'Approver RBAC role required.' });
      }
      if (
        isReviewerMutationRoute &&
        !hasRequiredRole(identity, 'operator') &&
        !hasRequiredRole(identity, 'approver')
      ) {
        return reply.code(403).send({ error: 'approver_role_required', message: 'Approver RBAC role required.' });
      }
      if (
        !isAdminRoute &&
        !isCapacityAdminRoute &&
        !isApprovalRoute &&
        !isReviewerMutationRoute &&
        !hasRequiredRole(identity, 'operator')
      ) {
        return reply.code(403).send({ error: 'forbidden', message: 'Insufficient RBAC role.' });
      }
    }
  });

  function resolveOrgId(
    request: { headers: Record<string, string | string[] | undefined> },
  ): string {
    const authenticated = requestAuth.get(request);
    if (authenticated && authenticated.method !== 'dev') {
      return authenticated.identity.orgId;
    }
    if (authMode !== 'dev') {
      throw new Error('Missing verified account identity');
    }
    const devOrg = request.headers['x-org-id'];
    return typeof devOrg === 'string' && devOrg.length > 0 ? devOrg : DEFAULT_ORG_ID;
  }

  function resolveActor(
    request: { headers: Record<string, string | string[] | undefined> },
  ): string {
    const authenticated = requestAuth.get(request);
    if (authenticated && authenticated.method !== 'dev') {
      return authenticated.identity.subject;
    }
    if (authMode !== 'dev') {
      throw new Error('Missing verified account identity');
    }
    const actor = request.headers['x-actor-subject'];
    return typeof actor === 'string' && actor.length > 0 ? actor : 'dev-operator@local';
  }

  function resolveProductRole(request: FastifyRequest): ProductAccessResolution {
    const authenticated = requestAuth.get(request);
    if (!authenticated) {
      return authMode === 'dev' ? 'owner' : null;
    }
    if (authenticated.method === 'dev') return 'owner';
    if (authenticated.membershipRole === 'reviewer') return 'viewer';
    if (authenticated.membershipRole) return authenticated.membershipRole;
    const identity = verifiedIdentities.get(request);
    if (!identity) return null;
    if (hasRequiredRole(identity, 'org_admin')) return 'owner';
    if (hasRequiredRole(identity, 'operator')) return 'maintainer';
    return identity.roles.length > 0 ? 'viewer' : null;
  }

  registerProductRoutes(app, {
    productRepository,
    resolveOrgId,
    resolveRole: resolveProductRole,
  });

  function resolveRequirementRole(request: FastifyRequest): RequirementAccessResolution {
    const authenticated = requestAuth.get(request);
    if (!authenticated) return null;
    if (authenticated.method === 'dev') return 'owner';
    if (authenticated.membershipRole) return authenticated.membershipRole;
    const identity = verifiedIdentities.get(request);
    if (!identity) return null;
    if (hasRequiredRole(identity, 'org_admin')) return 'owner';
    if (hasRequiredRole(identity, 'operator')) return 'maintainer';
    if (hasRequiredRole(identity, 'approver')) return 'reviewer';
    return identity.roles.length > 0 ? 'viewer' : null;
  }

  registerRequirementRoutes(app, {
    requirementRepository,
    productRepository,
    objectStore,
    resolveOrgId,
    resolveRole: resolveRequirementRole,
    resolveUserId: (request) => requestAuth.get(request)?.userId ?? null,
    capabilitySecret:
      process.env.PREVIEW_TOKEN_SECRET ??
      process.env.ATTESTATION_SECRET ??
      'dev-preview-capability-secret-change-me',
    authMode: authMode === 'oidc' ? 'oidc' : 'dev',
    consoleOrigin: process.env.CONSOLE_ORIGIN ?? 'http://127.0.0.1:14100',
    previewOrigin: process.env.PREVIEW_ORIGIN || undefined,
  });

  const deliveryPlanOrchestrator = new DeliveryPlanOrchestrator({
    deliveryPlanRepository,
    requirementRepository,
    issueIntakeRepository,
    dispatchSpecAuthoringItem: async ({ orgId, item, issueIntake, actor }) => {
      const project = await specStore.getProject(orgId, item.projectId);
      if (!project) {
        throw Object.assign(new Error('Delivery plan project was not found'), {
          statusCode: 404,
          code: 'DELIVERY_PLAN_PROJECT_NOT_FOUND',
        });
      }
      const baseSha = await resolveIssueBaseSha(project);
      return enqueueSpecAuthoringRun({
        intake: issueIntake,
        project,
        baseSha,
        actor,
      });
    },
  });

  registerDeliveryPlanRoutes(app, {
    deliveryPlanRepository,
    productRepository,
    requirementRepository,
    orchestrator: deliveryPlanOrchestrator,
    resolveOrgId,
    resolveRole: resolveRequirementRole,
    resolveUserId: (request) => requestAuth.get(request)?.userId ?? null,
    resolveActor,
  });

  const settingsState = registerSettingsRoutes(app, {
    pool: pgPool,
    specStore,
    secretResolver,
    forgeAdapter: (kind) => forgeRegistry.get(kind),
    registerTemplate: (orgId, definition) => orchestrator.registerTemplate(orgId, definition),
    listTemplates: (orgId) => orchestrator.listTemplates(orgId),
    applyCapacityPolicy: (orgId, policy) => {
      dailyTokenBudgets.set(orgId, policy.dailyTokenBudget);
      memScheduler.setOrgQuota(orgId, {
        maxActiveTasks: policy.maxConcurrentTasks,
        maxQueuedRuns: policy.maxConcurrentRuns,
        maxRunSeconds: policy.sandboxTimeoutSec,
      });
    },
    releaseMemoryResourceLock: (orgId, lockKey) => {
      const locks = (
        memScheduler as unknown as {
          locks: Map<
            string,
            {
              lockKey: string;
              runId: string;
              taskId: string;
              leaseEpoch: number;
              leaseUntilMs: number;
            }
          >;
        }
      ).locks;
      const key = `${orgId}:${lockKey}`;
      const lock = locks.get(key);
      if (!lock) return null;
      locks.delete(key);
      return {
        lockKey: lock.lockKey,
        runId: lock.runId,
        taskId: lock.taskId,
        leaseEpoch: lock.leaseEpoch,
        leaseUntil: new Date(lock.leaseUntilMs).toISOString(),
      };
    },
    resolveOrgId,
    resolveActor,
    resolveUserId: (request) => requestAuth.get(request)?.userId ?? null,
  });

  function appendIssueIntakeAudit(input: {
    orgId: string;
    runId?: string;
    eventKey: string;
    eventType: string;
    actorSubject: string;
    payload: Record<string, unknown>;
  }): void {
    publisher.appendAudit({
      orgId: input.orgId,
      runId: input.runId,
      eventKey: input.eventKey,
      eventType: input.eventType,
      actorSubject: input.actorSubject,
      payload: input.payload,
    });
  }

  registerTrackerRoutes(app, {
    issueIntakeRepository,
    specStore,
    trackerWebhookSecrets: options.trackerWebhookSecrets,
    triageCapacityPolicy: options.triageCapacityPolicy,
    authMode: authMode === 'dev' ? 'dev' : 'oidc',
    defaultOrgId: DEFAULT_ORG_ID,
    resolveOrgId,
    resolveActor,
    appendAudit: appendIssueIntakeAudit,
  });

  registerCollaborationRoutes(app, {
    pool: pgPool,
    authMode,
    issueIntakeRepository,
    specStore,
    orchestrator,
    publisher,
    resolveOrgId,
    resolveActor,
    hasApproverRole: (request) => {
      const identity = verifiedIdentities.get(request);
      return identity ? hasRequiredRole(identity, 'approver') : authMode === 'dev';
    },
  });

  async function saveIssueIntake(input: {
    orgId: string;
    projectId: string;
    issueNumber: string;
    title: string;
    issueUrl?: string | null;
    profile?: 'bugfix' | 'feature';
    phase?: IssueIntakeRow['phase'];
    reservedChangeKey?: string;
    autoImplRequested?: boolean;
    triageCommentId?: string | null;
    latestIssueSnapshotSha?: string | null;
    metadata?: Record<string, unknown>;
  }): Promise<{ intake: IssueIntakeRow; created: boolean }> {
    const sourceKind = 'forge_issue';
    const externalIssueId = input.issueNumber;
    const existing = await issueIntakeRepository.findByExternalIssue(
      input.orgId,
      input.projectId,
      sourceKind,
      externalIssueId,
    );
    if (existing?.phase === 'closed' && input.phase !== 'closed') {
      throw Object.assign(new Error('Issue intake is closed'), {
        statusCode: 409,
        code: 'ISSUE_INTAKE_CLOSED',
      });
    }

    const metadata = { ...(existing?.metadata ?? {}), ...(input.metadata ?? {}) };
    const reservedChangeKey =
      input.reservedChangeKey ??
      existing?.reservedChangeKey ??
      reserveIssueChangeKey(input.issueNumber, input.title);
    let intake = await issueIntakeRepository.upsertIntake({
      orgId: input.orgId,
      id: crypto.randomUUID(),
      projectId: input.projectId,
      sourceKind,
      externalIssueId,
      issueNumber: input.issueNumber,
      issueUrl: input.issueUrl ?? existing?.issueUrl ?? null,
      title: input.title,
      reservedChangeKey,
      profile: existing?.profile ?? input.profile ?? 'bugfix',
      phase: existing?.phase ?? input.phase ?? 'triage_queued',
      triageCommentId: input.triageCommentId ?? existing?.triageCommentId ?? null,
      latestIssueSnapshotSha:
        input.latestIssueSnapshotSha ?? existing?.latestIssueSnapshotSha ?? null,
      clarificationsLeft: existing?.clarificationsLeft ?? 2,
      autoImplRequested:
        input.autoImplRequested ?? existing?.autoImplRequested ?? false,
      metadata,
    });

    if (input.phase && intake.phase !== input.phase) {
      const transitioned = await issueIntakeRepository.transitionPhase({
        orgId: input.orgId,
        intakeId: intake.id,
        expectedPhase: intake.phase,
        nextPhase: input.phase,
      });
      if (!transitioned) {
        throw Object.assign(new Error('Issue intake phase changed concurrently'), {
          statusCode: 409,
          code: 'ISSUE_INTAKE_PHASE_CONFLICT',
        });
      }
      intake = transitioned;
    }

    if (input.reservedChangeKey && intake.reservedChangeKey !== input.reservedChangeKey) {
      const reserved = await issueIntakeRepository.reserveChangeKey({
        orgId: input.orgId,
        intakeId: intake.id,
        changeKey: input.reservedChangeKey,
      });
      if (!reserved) {
        throw Object.assign(new Error('Issue intake change key could not be reserved'), {
          statusCode: 409,
          code: 'ISSUE_INTAKE_CHANGE_KEY_CONFLICT',
        });
      }
      intake = reserved;
    }

    if (input.autoImplRequested !== undefined) {
      const updated = await issueIntakeRepository.updateTriageState({
        orgId: input.orgId,
        intakeId: intake.id,
        autoImplRequested: input.autoImplRequested,
      });
      if (updated) intake = updated;
    }

    return { intake, created: !existing };
  }

  async function resolveIssueBaseSha(
    project: ProjectRecord,
    provided?: string,
  ): Promise<string> {
    const candidate = provided
      ?? await forgeRegistry
        .get(project.forgeKind)
        .readRef(
          {
            forgeKind: project.forgeKind,
            instance: project.forgeInstance,
            id: project.forgeRepoId,
          },
          `refs/heads/${project.defaultBranch}`,
        )
        .catch(() => null);
    const parsed = GitOidSchema.safeParse(candidate);
    if (!parsed.success) {
      throw Object.assign(new Error('A valid default-branch base SHA is required'), {
        statusCode: 412,
        code: 'MISSING_BASE_SHA',
      });
    }
    return parsed.data;
  }

  async function captureAndPersistIssueSnapshot(input: {
    intake: IssueIntakeRow;
    project: ProjectRecord;
  }): Promise<IssueIntakeRow> {
    const storedSnapshot = input.intake.metadata.issueSnapshot;
    const issueSnapshot = await captureSanitizedIssueSnapshot({
      intake: input.intake,
      project: input.project,
      adapter: forgeRegistry.get(input.project.forgeKind),
    });
    if (issueSnapshot === storedSnapshot) {
      return input.intake;
    }
    const updated = await issueIntakeRepository.updateTriageState({
      orgId: input.intake.orgId,
      intakeId: input.intake.id,
      metadata: {
        ...input.intake.metadata,
        issueSnapshot,
      },
    });
    if (!updated) {
      throw Object.assign(new Error('Issue snapshot could not be persisted'), {
        statusCode: 409,
        code: 'ISSUE_SNAPSHOT_UPDATE_FAILED',
      });
    }
    return updated;
  }

  async function enqueueSpecAuthoringRun(input: {
    intake: IssueIntakeRow;
    project: ProjectRecord;
    baseSha: string;
    actor: string;
  }): Promise<{ created: boolean; runId: string }> {
    const dailyTokenBudget = await resolveDailyTokenBudget(input.intake.orgId);
    if (!await tokenBudgetTracker.checkBudgetDurable(input.intake.orgId, dailyTokenBudget)) {
      metrics.incrementTokenBudgetRejections();
      throw Object.assign(new Error('Daily token budget exceeded'), {
        statusCode: 429,
        code: 'daily_token_budget_exceeded',
      });
    }
    const templateSlug = input.intake.profile === 'bugfix'
      ? 'issue-triage-to-spec-bug'
      : 'issue-triage-to-spec-feature';
    const template = await orchestrator.findTemplate(input.intake.orgId, { templateSlug });
    if (!template) {
      throw Object.assign(new Error(`Workflow template not found: ${templateSlug}`), {
        statusCode: 404,
        code: 'TEMPLATE_NOT_FOUND',
      });
    }
    const backend = process.env.DEFAULT_AGENT_BACKEND;
    const model = process.env.DEFAULT_AGENT_MODEL?.trim() || undefined;
    const created = await orchestrator.createRun({
      orgId: input.intake.orgId,
      projectId: input.project.id,
      specId: `issue-intake:${input.intake.id}`,
      runKind: 'spec_authoring',
      issueIntakeId: input.intake.id,
      specChangeKey: input.intake.reservedChangeKey,
      specBundleSha: crypto
        .createHash('sha256')
        .update(`issue-intake:${input.intake.id}:${input.intake.reservedChangeKey}`)
        .digest('hex'),
      template,
      requestKey: `spec-authoring:${input.intake.id}:${input.intake.reservedChangeKey}`,
      targetRef: `refs/heads/${input.project.defaultBranch}`,
      baseSha: input.baseSha,
      initiatedBy: input.actor,
      agentOverride: backend || model ? { backend, model } : undefined,
      specMeta: {
        title: input.intake.title,
        targetPaths: ['openspec/changes/**'],
      },
    });
    return { created: created.created, runId: created.run.id };
  }

  app.get('/healthz', async () => ({
    status: 'ok',
    service: 'aidevos-open-control-plane',
    authMode,
    persistence: pgPool ? 'postgres' : 'memory',
    objectStore: objectStore.kind,
    forges: forgeRegistry.listKinds(),
  }));

  app.get('/metrics', async (_req, reply) => {
    return reply.type('text/plain; version=0.0.4').send(metrics.formatPrometheus());
  });

  app.get('/api/v1/auth/me', async (request) => {
    const authenticated = requestAuth.get(request);
    if (authenticated) {
      return {
        authMode,
        identity: authenticated.identity,
        authMethod: authenticated.method,
        user: authenticated.user ? publicUser(authenticated.user) : null,
        membership: authenticated.membershipRole
          ? {
              orgId: authenticated.identity.orgId,
              userId: authenticated.userId,
              role: authenticated.membershipRole,
            }
          : null,
      };
    }
    return {
      authMode,
      identity: {
        subject: resolveActor(request),
        orgId: resolveOrgId(request),
        roles: ['viewer', 'operator', 'approver', 'org_admin'],
        groups: ['dev-local'],
      },
    };
  });

  async function detectOptionalAuthentication(
    request: FastifyRequest,
  ): Promise<boolean> {
    if (requestAuth.has(request)) return true;
    if (authMode === 'dev') return true;

    const bearerToken = request.headers.authorization?.startsWith('Bearer ')
      ? request.headers.authorization.slice(7).trim()
      : null;
    const sessionToken = getSessionTokenFromCookieHeader(request.headers.cookie);
    try {
      if (bearerToken?.startsWith(PERSONAL_ACCESS_TOKEN_PREFIX)) {
        const lookup = await accountRepository.findApiTokenByHash(
          hashPersonalAccessToken(bearerToken),
        );
        if (!lookup) return false;
        const membership = await accountRepository.getMember(
          lookup.token.orgId,
          lookup.token.userId,
        );
        return lookup.user.status === 'active' && membership !== null;
      }
      if (sessionToken) {
        const lookup = await accountRepository.findSessionByTokenHash(
          hashSessionToken(sessionToken),
        );
        if (!lookup || lookup.user.status !== 'active' || !lookup.session.activeOrgId) {
          return false;
        }
        const membership = await accountRepository.getMember(
          lookup.session.activeOrgId,
          lookup.session.userId,
        );
        return membership !== null;
      }
      if (bearerToken && authMode === 'oidc' && options.oidcConfig) {
        await verifyOidcBearerTokenAsync(bearerToken, options.oidcConfig);
        return true;
      }
    } catch {
      return false;
    }
    return false;
  }

  app.get('/api/v1/auth/status', async (request) => {
    let setupRequired = false;
    if (authMode === 'local') {
      setupRequired = await accountRepository.isInitialized().catch(() => false) === false;
    }
    return {
      authMode,
      setupRequired,
      authenticated: await detectOptionalAuthentication(request),
      oidc: {
        verifierConfigured: Boolean(options.oidcConfig),
        browserConfigured: Boolean(options.oidcBrowserConfig?.clientId &&
          options.oidcBrowserConfig.redirectUri && options.oidcBrowserConfig.tokenEndpoint &&
          (options.oidcBrowserConfig.authorizationEndpoint || options.oidcBrowserConfig.authorizationUrl)),
      },
    };
  });

  app.post('/api/v1/auth/setup', async (request, reply) => {
    if (authMode !== 'local') {
      return reply.code(403).send({
        error: 'setup_not_available',
        message: 'One-time local account setup is available only in AUTH_MODE=local.',
      });
    }
    const body = unwrapBody<Record<string, unknown>>(request.body);
    try {
      const email = requiredString(body, 'email', 320);
      const displayName = requiredString(body, ['displayName', 'name'], 200);
      const password = requiredString(body, 'password', 1_024);
      const orgId = typeof body.orgId === 'string' && body.orgId ? body.orgId : DEFAULT_ORG_ID;
      const orgSlug = typeof body.orgSlug === 'string' && body.orgSlug ? body.orgSlug : DEFAULT_ORG_SLUG;
      const created = await accountRepository.setup({
        orgId,
        orgSlug,
        email,
        displayName,
        password,
      });
      const sessionToken = generateSessionToken();
      const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60_000).toISOString();
      await accountRepository.createSession({
        userId: created.user.id,
        activeOrgId: created.membership.orgId,
        tokenHash: hashSessionToken(sessionToken),
        expiresAt,
      });
      reply.header(
        'set-cookie',
        serializeSessionCookie(sessionToken, {
          expiresAt,
          secure: process.env.NODE_ENV === 'production',
        }),
      );
      return reply.code(201).send({
        authMode,
        user: publicUser(created.user),
        membership: created.membership,
        identity: {
          subject: created.user.email,
          orgId: created.membership.orgId,
          roles: [mapAccountRoleToEnterpriseRole(created.membership.role)],
          groups: [created.membership.role],
        },
      });
    } catch (error) {
      return sendAccountError(reply, error);
    }
  });

  app.post('/api/v1/auth/login', async (request, reply) => {
    if (authMode !== 'local') {
      return reply.code(403).send({
        error: 'local_login_not_available',
        message: 'Local password login is available only in AUTH_MODE=local.',
      });
    }
    const body = unwrapBody<Record<string, unknown>>(request.body);
    try {
      const email = requiredString(body, 'email', 320);
      const password = requiredString(body, 'password', 1_024);
      const user = await accountRepository.findUserByEmail(email);
      if (!user?.passwordHash || user.status !== 'active' || !verifyPassword(password, user.passwordHash)) {
        return reply.code(401).send({
          error: 'invalid_credentials',
          message: 'Email or password is incorrect.',
        });
      }
      const memberships = await accountRepository.listUserMemberships(user.id);
      const requestedOrgId = typeof body.orgId === 'string' ? body.orgId : null;
      const membership = requestedOrgId
        ? memberships.find((candidate) => candidate.orgId === requestedOrgId)
        : memberships[0];
      if (!membership) {
        return reply.code(403).send({
          error: 'organization_membership_required',
          message: 'The user has no membership in the requested organization.',
        });
      }
      const sessionToken = generateSessionToken();
      const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60_000).toISOString();
      await accountRepository.createSession({
        userId: user.id,
        activeOrgId: membership.orgId,
        tokenHash: hashSessionToken(sessionToken),
        expiresAt,
      });
      reply.header(
        'set-cookie',
        serializeSessionCookie(sessionToken, {
          expiresAt,
          secure: process.env.NODE_ENV === 'production',
        }),
      );
      return {
        authMode,
        user: publicUser(user),
        membership,
        identity: {
          subject: user.email,
          orgId: membership.orgId,
          roles: [mapAccountRoleToEnterpriseRole(membership.role)],
          groups: [membership.role],
        },
      };
    } catch (error) {
      return sendAccountError(reply, error);
    }
  });

  app.post('/api/v1/auth/logout', async (request, reply) => {
    const authenticated = requestAuth.get(request);
    if (authenticated?.sessionId) {
      await accountRepository.revokeSession(authenticated.sessionId);
    } else {
      const sessionToken = getSessionTokenFromCookieHeader(request.headers.cookie);
      if (sessionToken) {
        const sessionLookup = await accountRepository.findSessionByTokenHash(
          hashSessionToken(sessionToken),
        );
        if (sessionLookup) {
          await accountRepository.revokeSession(sessionLookup.session.id);
        }
      }
    }
    reply.header(
      'set-cookie',
      serializeClearedSessionCookie({ secure: process.env.NODE_ENV === 'production' }),
    );
    return { ok: true };
  });

  app.post('/api/v1/auth/switch-org', async (request, reply) => {
    const authenticated = requestAuth.get(request);
    if (!authenticated?.sessionId || !authenticated.userId) {
      return reply.code(400).send({
        error: 'session_required',
        message: 'Organization switching requires an authenticated session.',
      });
    }
    const body = unwrapBody<Record<string, unknown>>(request.body);
    const orgId = requiredString(body, 'orgId', 64);
    try {
      await accountRepository.switchSessionOrg(authenticated.sessionId, authenticated.userId, orgId);
      const membership = await accountRepository.getMember(orgId, authenticated.userId);
      if (!membership) {
        return reply.code(403).send({
          error: 'organization_membership_required',
          message: 'No organization membership exists for this user.',
        });
      }
      return {
        identity: {
          subject: authenticated.identity.subject,
          orgId,
          roles: [mapAccountRoleToEnterpriseRole(membership.role)],
          groups: [membership.role],
        },
        membership,
      };
    } catch (error) {
      return sendAccountError(reply, error);
    }
  });

  app.get('/api/v1/auth/oidc/login', async (request, reply) => {
    const config = options.oidcBrowserConfig;
    const authorizationEndpoint = config?.authorizationEndpoint ?? config?.authorizationUrl;
    if (!config?.tokenEndpoint || !authorizationEndpoint) {
      return reply.code(501).send({
        error: 'oidc_browser_flow_not_configured',
        message: 'OIDC authorization endpoint is not configured.',
      });
    }
    try {
      const pkce = createPkcePair();
      const bindingNonce = crypto.randomBytes(32).toString('hex');
      const bindingHash = crypto.createHash('sha256').update(bindingNonce).digest('hex');
      const stateRecord = await oidcStateStorage.create(pkce.codeVerifier, bindingHash);
      const authorizationUrl = new URL(authorizationEndpoint);
      authorizationUrl.searchParams.set('response_type', 'code');
      authorizationUrl.searchParams.set('client_id', config.clientId);
      authorizationUrl.searchParams.set('redirect_uri', config.redirectUri);
      authorizationUrl.searchParams.set('scope', (config.scopes ?? ['openid', 'profile', 'email']).join(' '));
      authorizationUrl.searchParams.set('state', stateRecord.state);
      authorizationUrl.searchParams.set('code_challenge', pkce.codeChallenge);
      authorizationUrl.searchParams.set('code_challenge_method', 'S256');
      for (const [name, value] of Object.entries(config.additionalParams ?? {})) {
        authorizationUrl.searchParams.set(name, value);
      }
      const secure = request.protocol === 'https' ? '; Secure' : '';
      const bindingCookie = 'aidevos_' + 'oidc_binding=' + bindingNonce +
        '; HttpOnly; SameSite=Lax; Path=/api/v1/auth/oidc/callback' + secure;
      return reply.code(302).header('set-cookie', bindingCookie)
        .header('location', authorizationUrl.toString()).send();
    } catch (error) {
      return reply.code(501).send({
        error: 'oidc_browser_flow_not_configured',
        message: error instanceof Error ? error.message : 'OIDC browser flow is unavailable.',
      });
    }
  });

  app.get('/api/v1/auth/oidc/callback', async (request, reply) => {
    const query = request.query as Record<string, unknown>;
    const state = typeof query.state === 'string' ? query.state : '';
    const code = typeof query.code === 'string' ? query.code : '';
    const bindingNonce = request.headers.cookie?.split(';').map((part) => part.trim())
      .find((part) => part.startsWith('aidevos_' + 'oidc_binding='))
      ?.slice(('aidevos_' + 'oidc_binding=').length);
    const bindingHash = bindingNonce && /^[0-9a-f]{64}$/.test(bindingNonce)
      ? crypto.createHash('sha256').update(bindingNonce).digest('hex')
      : null;
    const clearBindingCookie = 'aidevos_' + 'oidc_binding=; HttpOnly; SameSite=Lax; ' +
      'Path=/api/v1/auth/oidc/callback; Max-Age=0';
    reply.header('set-cookie', clearBindingCookie);
    const stateRecord = bindingHash ? await oidcStateStorage.consume(state, bindingHash) : null;
    if (!stateRecord || !code) {
      return reply.code(400).send({
        error: 'invalid_oidc_callback',
        message: 'OIDC state or authorization code is missing or invalid.',
      });
    }

    const config = options.oidcBrowserConfig;
    const oidcConfig = options.oidcConfig;
    if (!config?.tokenEndpoint || !oidcConfig) {
      return reply.code(501).send({
        error: 'oidc_token_exchange_not_configured',
        message: 'OIDC token endpoint and verifier configuration are required.',
      });
    }

    let idToken: string;
    try {
      idToken = await exchangeOidcAuthorizationCode({
        tokenEndpoint: config.tokenEndpoint,
        clientId: config.clientId,
        clientSecret: config.clientSecret,
        redirectUri: config.redirectUri,
        code,
        codeVerifier: stateRecord.codeVerifier,
        fetchImpl: config.fetchImpl,
      });
    } catch {
      return reply.code(401).send({
        error: 'oidc_token_exchange_failed',
        message: 'OIDC authorization code exchange failed.',
      });
    }

    let identity: VerifiedIdentity;
    try {
      identity = await verifyOidcBearerTokenAsync(idToken, oidcConfig);
    } catch {
      return reply.code(401).send({
        error: 'oidc_token_exchange_failed',
        message: 'OIDC id_token verification failed.',
      });
    }

    const profile = readOidcProfileClaims(idToken, identity.subject);
    let provisioned: ProvisionOidcUserResult;
    try {
      provisioned = await accountRepository.provisionOidcUser({
        provider: oidcConfig.issuer,
        subject: identity.subject,
        emailVerified: profile.emailVerified,
        email: profile.email,
        displayName: profile.displayName,
        orgId: identity.orgId,
        role: mapEnterpriseRoleToAccountRole(selectHighestEnterpriseRole(identity.roles)),
      });
    } catch (error) {
      if (error instanceof OidcEmailUnverifiedError) {
        return reply.code(403).send({ error: 'oidc_email_unverified' });
      }
      if (error instanceof AccountDisabledError) {
        return reply.code(403).send({
          error: 'oidc_user_disabled',
          message: 'The linked account is disabled.',
        });
      }
      return reply.code(401).send({
        error: 'oidc_identity_provisioning_failed',
        message: 'OIDC identity could not be provisioned for the verified organization.',
      });
    }

    const sessionToken = generateSessionToken();
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60_000).toISOString();
    await accountRepository.createSession({
      userId: provisioned.user.id,
      activeOrgId: provisioned.membership.orgId,
      tokenHash: hashSessionToken(sessionToken),
      expiresAt,
    });
    oidcSessionIdentities.set(hashSessionToken(sessionToken), identity);
    reply.header(
      'set-cookie',
      [clearBindingCookie, serializeSessionCookie(sessionToken, {
        expiresAt,
        secure: process.env.NODE_ENV === 'production',
      })],
    );
    return reply
      .code(302)
      .header('location', sanitizeOidcPostLoginRedirect(config.postLoginRedirectUrl))
      .send();
  });

  app.get('/api/v1/auth/tokens', async (request, reply) => {
    const authenticated = requestAuth.get(request);
    if (!authenticated?.userId) {
      return reply.code(401).send({ error: 'unauthorized', message: 'Account identity required.' });
    }
    const tokens = await accountRepository.listApiTokens(
      authenticated.identity.orgId,
      authenticated.userId,
    );
    return { tokens: tokens.map(publicApiToken) };
  });

  app.post('/api/v1/auth/tokens', async (request, reply) => {
    const authenticated = requestAuth.get(request);
    if (!authenticated?.userId) {
      return reply.code(401).send({ error: 'unauthorized', message: 'Account identity required.' });
    }
    const body = unwrapBody<Record<string, unknown>>(request.body);
    try {
      const name = requiredString(body, 'name', 200);
      const roleValue = body.role ?? authenticated.membershipRole ?? 'viewer';
      if (!isAccountRole(roleValue)) {
        throw new Error('role must be owner, maintainer, reviewer, or viewer');
      }
      if (!hasRequiredRole(authenticated.identity, mapAccountRoleToEnterpriseRole(roleValue))) {
        return reply.code(403).send({
          error: 'forbidden',
          message: 'A token cannot be created with a role above the caller role.',
        });
      }
      const expiresAt = parseOptionalFutureDate(body.expiresAt, 'expiresAt');
      const generated = generatePersonalAccessToken();
      const token = await accountRepository.createApiToken({
        orgId: authenticated.identity.orgId,
        userId: authenticated.userId,
        name,
        tokenHash: generated.tokenHash,
        role: roleValue,
        expiresAt,
      });
      return reply.code(201).send({
        token: generated.token,
        apiToken: publicApiToken(token),
        warning: 'This token is shown only once.',
      });
    } catch (error) {
      return sendAccountError(reply, error);
    }
  });

  app.delete<{ Params: { id: string } }>(
    '/api/v1/auth/tokens/:id',
    async (request, reply) => {
      const authenticated = requestAuth.get(request);
      if (!authenticated?.userId) {
        return reply.code(401).send({ error: 'unauthorized', message: 'Account identity required.' });
      }
      const revoked = await accountRepository.revokeApiToken(
        authenticated.identity.orgId,
        request.params.id,
        authenticated.userId,
      );
      if (!revoked) {
        return reply.code(404).send({
          error: 'api_token_not_found',
          message: 'API token was not found.',
        });
      }
      return { revoked: true };
    },
  );

  app.get('/api/v1/org/members', async (request, reply) => {
    const authenticated = requestAuth.get(request);
    if (!authenticated) {
      return reply.code(401).send({ error: 'unauthorized', message: 'Account identity required.' });
    }
    const memberships = await accountRepository.listMembers(authenticated.identity.orgId);
    const members = await Promise.all(
      memberships.map(async (membership) => ({
        ...membership,
        user: await accountRepository.findUserById(membership.userId),
      })),
    );
    return {
      members: members.map((member) => ({
        ...member,
        user: member.user ? publicUser(member.user) : null,
      })),
    };
  });

  app.post('/api/v1/org/members', async (request, reply) => {
    const authenticated = requestAuth.get(request);
    if (!authenticated || !hasRequiredRole(authenticated.identity, 'org_admin')) {
      return reply.code(403).send({ error: 'admin_role_required', message: 'Owner role required.' });
    }
    const body = unwrapBody<Record<string, unknown>>(request.body);
    try {
      const role = body.role;
      if (!isAccountRole(role)) {
        throw new Error('role must be owner, maintainer, reviewer, or viewer');
      }
      const existingUserId = typeof body.userId === 'string' ? body.userId : undefined;
      const created = existingUserId
        ? await accountRepository.createMember({
            orgId: authenticated.identity.orgId,
            userId: existingUserId,
            role,
          })
        : await accountRepository.createMember({
            orgId: authenticated.identity.orgId,
            email: requiredString(body, 'email', 320),
            displayName: requiredString(body, ['displayName', 'name'], 200),
            passwordHash:
              typeof body.password === 'string' && body.password
                ? hashPassword(requiredString(body, 'password', 1_024))
                : null,
            role,
          });
      return reply.code(201).send({
        user: publicUser(created.user),
        membership: created.membership,
      });
    } catch (error) {
      return sendAccountError(reply, error);
    }
  });

  app.patch<{ Params: { userId: string } }>(
    '/api/v1/org/members/:userId',
    async (request, reply) => {
      const authenticated = requestAuth.get(request);
      if (!authenticated || !hasRequiredRole(authenticated.identity, 'org_admin')) {
        return reply.code(403).send({ error: 'admin_role_required', message: 'Owner role required.' });
      }
      const body = unwrapBody<Record<string, unknown>>(request.body);
      const role = body.role;
      if (!isAccountRole(role)) {
        return reply.code(400).send({
          error: 'account_request_invalid',
          message: 'role must be owner, maintainer, reviewer, or viewer',
        });
      }
      try {
        const membership = await accountRepository.updateMember({
          orgId: authenticated.identity.orgId,
          userId: request.params.userId,
          role,
        });
        return { membership };
      } catch (error) {
        return sendAccountError(reply, error);
      }
    },
  );

  app.delete<{ Params: { userId: string } }>(
    '/api/v1/org/members/:userId',
    async (request, reply) => {
      const authenticated = requestAuth.get(request);
      if (!authenticated || !hasRequiredRole(authenticated.identity, 'org_admin')) {
        return reply.code(403).send({ error: 'admin_role_required', message: 'Owner role required.' });
      }
      try {
        await accountRepository.deleteMember(authenticated.identity.orgId, request.params.userId);
        return reply.code(204).send();
      } catch (error) {
        return sendAccountError(reply, error);
      }
    },
  );

  app.get('/api/v1/forges', async () => ({
    supported: forgeRegistry.listKinds(),
  }));

  app.get('/api/v1/capacity', async (request) => {
    const orgId = resolveOrgId(request);
    const dailyTokenBudget = await resolveDailyTokenBudget(orgId);
    const dailyTokensUsed = await tokenBudgetTracker.getDailyUsageDurable(orgId);
    const dailyTokenTelemetry =
      dailyTokenBudget !== undefined || dailyTokensUsed > 0
        ? { dailyTokensUsed }
        : {};

    if (!pgPool) {
      const runs = await orchestrator.listRuns(orgId);
      return {
        quotaPolicies: [{
          ...DEFAULT_CAPACITY_POLICY,
          ...(dailyTokenBudget === undefined ? {} : { dailyTokenBudget }),
        }],
        activeRuns: runs.filter((run) =>
          run.state === 'running' ||
          run.state === 'publishing' ||
          run.state === 'awaiting_review',
        ).length,
        queuedRuns: runs.filter((run) => run.state === 'queued').length,
        activeLocks: [],
        ...dailyTokenTelemetry,
      };
    }

    return withOrgTransaction(pgPool, orgId, async (client) => {
      const quotaResult = await client.query<{
        org_id: string;
        max_active_tasks: number;
        max_queued_runs: number;
        max_run_seconds: number;
        max_cpu_millis: number;
        max_memory_mib: number;
      }>(
        `SELECT org_id, max_active_tasks, max_queued_runs, max_run_seconds, max_cpu_millis, max_memory_mib
         FROM quota_policies
         WHERE org_id = $1`,
        [orgId],
      );
      const runCountResult = await client.query<{ state: string; count: string }>(
        `SELECT state, COUNT(*)::integer AS count
         FROM runs
         WHERE org_id = $1
           AND state IN ('running', 'publishing', 'awaiting_review', 'queued')
         GROUP BY state`,
        [orgId],
      );
      const lockResult = await client.query<{
        lock_key: string;
        run_id: string;
        task_id: string;
        lease_epoch: string;
        lease_until: Date;
      }>(
        `SELECT lock_key, run_id, task_id, lease_epoch, lease_until
         FROM resource_locks
         WHERE org_id = $1
           AND lease_until > now()
         ORDER BY lock_key`,
        [orgId],
      );

      const runCounts = new Map(
        runCountResult.rows.map((row) => [row.state, Number(row.count)]),
      );
      return {
        quotaPolicies: quotaResult.rows.length > 0
          ? quotaResult.rows.map((row) => ({
              id: row.org_id,
              scope: 'org',
              maxConcurrentRuns: row.max_queued_runs,
              maxConcurrentTasks: row.max_active_tasks,
              sandboxTimeoutSec: row.max_run_seconds,
              maxQueuedRuns: row.max_queued_runs,
              maxCpuMillis: row.max_cpu_millis,
              maxMemoryMib: row.max_memory_mib,
              ...(dailyTokenBudget === undefined ? {} : { dailyTokenBudget }),
            }))
          : [{
              ...DEFAULT_CAPACITY_POLICY,
              ...(dailyTokenBudget === undefined ? {} : { dailyTokenBudget }),
            }],
        activeRuns:
          (runCounts.get('running') ?? 0) +
          (runCounts.get('publishing') ?? 0) +
          (runCounts.get('awaiting_review') ?? 0),
        queuedRuns: runCounts.get('queued') ?? 0,
        activeLocks: lockResult.rows.map((row) => ({
          lockKey: row.lock_key,
          runId: row.run_id,
          taskId: row.task_id,
          leaseEpoch: Number(row.lease_epoch),
          leaseUntil:
            row.lease_until instanceof Date
              ? row.lease_until.toISOString()
              : String(row.lease_until),
        })),
        ...dailyTokenTelemetry,
      };
    });
  });

  app.get('/api/v1/templates', async (request) => {
    const orgId = resolveOrgId(request);
    const templates = await orchestrator.listTemplates(orgId);
    if (pgPool) {
      const availability = await withOrgTransaction(pgPool, orgId, async (client) => {
        const result = await client.query<{ id: string; enabled: unknown }>(
          `SELECT id, definition -> 'enabled' AS enabled
           FROM workflow_templates
           WHERE org_id = $1`,
          [orgId],
        );
        return result.rows;
      });
      for (const row of availability) {
        settingsState.setTemplateEnabled(row.id, row.enabled !== false);
      }
    }
    return { templates: templates.map((template) => settingsState.withTemplateAvailability(template)) };
  });

  app.post('/api/v1/projects', async (request, reply) => {
    const orgId = resolveOrgId(request);
    const body = unwrapBody<{
      id?: string;
      forgeKind: ForgeKind;
      forgeInstance: string;
      forgeRepoId: string;
      defaultBranch?: string;
      forgeSecretRef?: string;
      localRepoPath?: string;
    }>(request.body);

    try {
      rejectSuspiciousSecrets(body);
    } catch (err) {
      return reply.code(400).send({
        error: 'raw_secret_forbidden',
        message: err instanceof Error ? err.message : 'Raw secret fields are forbidden.',
      });
    }
    const parsedKind = ForgeKindSchema.safeParse(body.forgeKind);
    if (!parsedKind.success) {
      return reply.code(400).send({ error: 'invalid_forge_kind' });
    }
    if (
      body.forgeSecretRef !== undefined &&
      (typeof body.forgeSecretRef !== 'string' ||
        !FORGE_SECRET_REF_PATTERN.test(body.forgeSecretRef))
    ) {
      return reply.code(400).send({
        error: 'invalid_secret_ref',
        message: 'forgeSecretRef must match /^(env|vault|kms):\\/\\/[^\\s]+$/ and contain no raw secret.',
      });
    }
    try {
      assertAllowedForgeInstance(body.forgeInstance);
    } catch (err) {
      return reply.code(400).send({
        error: 'forge_instance_not_allowed',
        message: err instanceof Error ? err.message : String(err),
      });
    }

    const project: ProjectRecord = {
      orgId,
      id: body.id ?? crypto.randomUUID(),
      forgeKind: parsedKind.data,
      forgeInstance: body.forgeInstance,
      forgeRepoId: body.forgeRepoId,
      defaultBranch: body.defaultBranch ?? 'main',
      forgeSecretRef: body.forgeSecretRef ?? `env://${parsedKind.data.toUpperCase()}_TOKEN`,
      localRepoPath: body.localRepoPath,
    };

    try {
      const saved = await specStore.createProject(project);
      await orchestrator.ensureOrgTemplates(orgId);
      return reply.code(201).send(saved);
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode ?? 400;
      return reply.code(status).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/v1/projects', async (request) => {
    const orgId = resolveOrgId(request);
    const projects = await specStore.listProjects(orgId);
    return { projects };
  });

  app.post<{ Params: { id: string } }>('/api/v1/projects/:id/sync-specs', async (request, reply) => {
    const orgId = resolveOrgId(request);
    const body = unwrapBody<{ repoRoot?: string; sourceSha?: string }>(request.body);
    try {
      const summary = await specSync.syncProjectSpecs({
        orgId,
        projectId: request.params.id,
        repoRootOverride: body?.repoRoot,
        sourceShaOverride: body?.sourceSha,
      });
      return summary;
    } catch (err) {
      return reply.code(400).send({
        error: 'spec_sync_failed',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.get<{ Params: { id: string }; Querystring: { latestOnly?: string } }>(
    '/api/v1/projects/:id/specs',
    async (request) => {
      const orgId = resolveOrgId(request);
      const latestOnly = request.query.latestOnly !== 'false';
      const specs = await specStore.listSpecRevisions(orgId, request.params.id, { latestOnly });
      return { specs };
    },
  );

  app.get<{ Params: { id: string } }>(
    '/api/v1/projects/:id/issue-intakes',
    async (request, reply) => {
      if (authMode === 'oidc') {
        const identity = verifiedIdentities.get(request);
        if (!identity || !hasRequiredRole(identity, 'viewer')) {
          return reply.code(403).send({ error: 'viewer_role_required' });
        }
      }
      const orgId = resolveOrgId(request);
      const project = await specStore.getProject(orgId, request.params.id);
      if (!project) return reply.code(404).send({ error: 'project_not_found' });
      return {
        issueIntakes: await issueIntakeRepository.listProjectIntakes(orgId, project.id),
      };
    },
  );

  app.post<{
    Params: { id: string; issueNumber: string };
  }>(
    '/api/v1/projects/:id/issue-intakes/:issueNumber/triage',
    async (request, reply) => {
      const orgId = resolveOrgId(request);
      const actor = resolveActor(request);
      const project = await specStore.getProject(orgId, request.params.id);
      if (!project) return reply.code(404).send({ error: 'project_not_found' });

      const body = unwrapBody<{
        title?: string;
        issueUrl?: string;
        profile?: 'bugfix' | 'feature';
        labels?: string[];
        reservedChangeKey?: string;
        enqueueSpecAuthoring?: boolean;
        baseSha?: string;
        metadata?: Record<string, unknown>;
      }>(request.body);
      const title = body?.title?.trim() || `Issue ${request.params.issueNumber}`;
      const profile = body?.profile === 'bugfix' || body?.profile === 'feature'
        ? body.profile
        : selectIssueProfile({ labels: body?.labels });

      try {
        const saved = await saveIssueIntake({
          orgId,
          projectId: project.id,
          issueNumber: request.params.issueNumber,
          title,
          issueUrl: body?.issueUrl,
          profile,
          phase: 'triage_queued',
          reservedChangeKey: body?.reservedChangeKey?.trim() || undefined,
          metadata: body?.metadata,
        });
        let intake = saved.intake;
        let specAuthoringRun: { created: boolean; runId: string } | undefined;
        if (body?.enqueueSpecAuthoring === true) {
          intake = await captureAndPersistIssueSnapshot({
            intake: saved.intake,
            project,
          });
          const baseSha = await resolveIssueBaseSha(project, body.baseSha);
          specAuthoringRun = await enqueueSpecAuthoringRun({
            intake,
            project,
            baseSha,
            actor,
          });
        }
        appendIssueIntakeAudit({
          orgId,
          runId: specAuthoringRun?.runId,
          eventKey: `issue-rest-triage:${crypto.randomUUID()}`,
          eventType: 'issue_intake_triage_queued',
          actorSubject: actor,
          payload: {
            projectId: project.id,
            issueNumber: request.params.issueNumber,
            intakeId: intake.id,
            phase: intake.phase,
            specAuthoringRun,
          },
        });
        return reply.code(saved.created ? 201 : 200).send({
          intake,
          ...(specAuthoringRun ? { specAuthoringRun } : {}),
        });
      } catch (err) {
        const status = (err as { statusCode?: number }).statusCode ?? 400;
        return reply.code(status).send({
          error: (err as { code?: string }).code ?? 'issue_intake_triage_failed',
          message: err instanceof Error ? err.message : String(err),
        });
      }
    },
  );

  app.post<{
    Params: { id: string; issueNumber: string };
  }>(
    '/api/v1/projects/:id/issue-intakes/:issueNumber/author-spec',
    async (request, reply) => {
      const orgId = resolveOrgId(request);
      const actor = resolveActor(request);
      const project = await specStore.getProject(orgId, request.params.id);
      if (!project) return reply.code(404).send({ error: 'project_not_found' });

      const body = unwrapBody<{
        title?: string;
        issueUrl?: string;
        profile?: 'bugfix' | 'feature';
        labels?: string[];
        authoringReviewId?: string;
        authoringHeadSha?: string;
        enqueueSpecAuthoring?: boolean;
        baseSha?: string;
        metadata?: Record<string, unknown>;
      }>(request.body);
      if (body?.authoringHeadSha && !GitOidSchema.safeParse(body.authoringHeadSha).success) {
        return reply.code(400).send({ error: 'invalid_authoring_head_sha' });
      }

      const title = body?.title?.trim() || `Issue ${request.params.issueNumber}`;
      const profile = body?.profile === 'bugfix' || body?.profile === 'feature'
        ? body.profile
        : selectIssueProfile({ labels: body?.labels });
      const reservedChangeKey = reserveIssueChangeKey(request.params.issueNumber, title);
      const metadata = {
        ...(body?.metadata ?? {}),
        ...(body?.authoringReviewId
          ? { authoringReviewId: body.authoringReviewId }
          : {}),
        ...(body?.authoringHeadSha
          ? { authoringHeadSha: body.authoringHeadSha }
          : {}),
      };

      try {
        const saved = await saveIssueIntake({
          orgId,
          projectId: project.id,
          issueNumber: request.params.issueNumber,
          title,
          issueUrl: body?.issueUrl,
          profile,
          phase: 'spec_authoring',
          reservedChangeKey,
          metadata,
        });
        let intake = saved.intake;
        let specAuthoringRun: { created: boolean; runId: string } | undefined;
        if (body?.enqueueSpecAuthoring === true) {
          intake = await captureAndPersistIssueSnapshot({
            intake: saved.intake,
            project,
          });
          const baseSha = await resolveIssueBaseSha(project, body.baseSha);
          specAuthoringRun = await enqueueSpecAuthoringRun({
            intake,
            project,
            baseSha,
            actor,
          });
        }
        appendIssueIntakeAudit({
          orgId,
          runId: specAuthoringRun?.runId,
          eventKey: `issue-rest-author-spec:${crypto.randomUUID()}`,
          eventType: 'issue_intake_spec_authoring',
          actorSubject: actor,
          payload: {
            projectId: project.id,
            issueNumber: request.params.issueNumber,
            intakeId: intake.id,
            reservedChangeKey,
            phase: intake.phase,
            specAuthoringRun,
          },
        });
        return reply.code(saved.created ? 201 : 200).send({
          intake,
          ...(specAuthoringRun ? { specAuthoringRun } : {}),
        });
      } catch (err) {
        const status = (err as { statusCode?: number }).statusCode ?? 400;
        return reply.code(status).send({
          error: (err as { code?: string }).code ?? 'issue_intake_author_spec_failed',
          message: err instanceof Error ? err.message : String(err),
        });
      }
    },
  );

  app.post('/api/v1/runs', async (request, reply) => {
    const orgId = resolveOrgId(request);
    const actor = resolveActor(request);
    const body = unwrapBody<{
      projectId: string;
      specId: string;
      templateSlug?: string;
      templateId?: string;
      requestKey?: string;
      targetRef?: string;
      baseSha?: string;
      agentBackend?: CoderBackendName;
      backendOverride?: CoderBackendName;
      agentModel?: string;
      modelOverride?: string;
      reviewerModel?: string;
      gatewayRoute?: string;
      wireApi?: 'responses' | 'chat';
      reviewerGatewayRoute?: string;
    }>(request.body);

    const project = await specStore.getProject(orgId, body.projectId);
    if (!project) return reply.code(404).send({ error: 'project_not_found' });

    const allSpecs = await specStore.listSpecRevisions(orgId, project.id, { latestOnly: false });
    const spec = allSpecs.find((s) => s.id === body.specId);
    if (!spec) return reply.code(404).send({ error: 'spec_not_found' });
    if (spec.state !== 'frozen') {
      return reply.code(400).send({ error: 'spec_not_frozen', message: 'Spec failed pre-flight lint and cannot run.' });
    }

    const template = await orchestrator.findTemplate(orgId, {
      templateId: body.templateId,
      templateSlug: body.templateSlug,
    });
    if (!template) return reply.code(404).send({ error: 'template_not_found' });
    const dailyTokenBudget = await resolveDailyTokenBudget(orgId);
    if (!await tokenBudgetTracker.checkBudgetDurable(orgId, dailyTokenBudget)) {
      metrics.incrementTokenBudgetRejections();
      return reply.code(429).send({
        error: 'daily_token_budget_exceeded',
        dailyTokensUsed: await tokenBudgetTracker.getDailyUsageDurable(orgId),
        dailyTokenBudget,
      });
    }

    try {
      const specVerificationCommands =
        template.slug !== 'compose-demo' && spec.verificationCommands?.length
          ? spec.verificationCommands
          : undefined;
      const effectiveBackend =
        body.agentBackend ??
        body.backendOverride ??
        (template.slug !== 'compose-demo' && process.env.DEFAULT_AGENT_BACKEND
          ? (process.env.DEFAULT_AGENT_BACKEND as CoderBackendName)
          : undefined);
      const effectiveModel =
        body.agentModel?.trim() ||
        body.modelOverride?.trim() ||
        (template.slug !== 'compose-demo' ? process.env.DEFAULT_AGENT_MODEL?.trim() : undefined) ||
        undefined;
      const effectiveReviewerModel = body.reviewerModel?.trim() || undefined;
      const effectiveGatewayRoute = body.gatewayRoute?.trim() || undefined;
      const effectiveReviewerGatewayRoute = body.reviewerGatewayRoute?.trim() || undefined;
      const gatewayRouting = {
        gatewayRoute: effectiveGatewayRoute,
        wireApi: body.wireApi,
        reviewerGatewayRoute: effectiveReviewerGatewayRoute,
      };
      const created = await orchestrator.createRun({
        orgId,
        projectId: project.id,
        specId: spec.id,
        specChangeKey: spec.changeKey,
        specBundleSha: spec.bundleSha,
        template: withAgentGatewayRouting(template, gatewayRouting),
        requestKey: body.requestKey ?? `${spec.changeKey}:rev${spec.revision}:${template.slug}`,
        targetRef: body.targetRef ?? `refs/heads/${project.defaultBranch}`,
        baseSha: body.baseSha ?? spec.sourceSha,
        initiatedBy: actor,
        specMeta: {
          title: spec.title,
          targetPaths: spec.targetPaths,
          verificationCommands: specVerificationCommands,
        },
        agentOverride:
          effectiveBackend || effectiveModel || effectiveReviewerModel
            ? {
                backend: effectiveBackend,
                model: effectiveModel,
                reviewerModel: effectiveReviewerModel,
              }
            : undefined,
      });
      if (created.created && !orchestrator.isPostgres) {
        const detail = memScheduler.getRun(orgId, created.run.id);
        if (detail) applyGatewayRoutingToTaskInputs(detail.tasks, gatewayRouting);
      }
      if (created.created) {
        metrics.incrementRunsDispatched();
        emitOrgEvent(orgId, 'run_created', { runId: created.run.id, specChangeKey: spec.changeKey });
      }
      return reply.code(created.created ? 201 : 200).send(created);
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode ?? 400;
      return reply.code(status).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/v1/batches', async (request, reply) => {
    const orgId = resolveOrgId(request);
    const actor = resolveActor(request);
    const body = unwrapBody<{
      projectId: string;
      specIds: string[];
      templateSlug?: string;
      baseSha?: string;
      enforceWaveBarrier?: boolean;
      agentBackend?: CoderBackendName;
      backendOverride?: CoderBackendName;
      agentModel?: string;
      modelOverride?: string;
      reviewerModel?: string;
      gatewayRoute?: string;
      wireApi?: 'responses' | 'chat';
      reviewerGatewayRoute?: string;
    }>(request.body);

    const project = await specStore.getProject(orgId, body.projectId);
    if (!project) return reply.code(404).send({ error: 'project_not_found' });

    const allSpecs = await specStore.listSpecRevisions(orgId, project.id, { latestOnly: false });
    const selectedSpecs = body.specIds
      .map((id) => allSpecs.find((s) => s.id === id))
      .filter((s): s is NonNullable<typeof s> => Boolean(s));

    const template = await orchestrator.findTemplate(orgId, { templateSlug: body.templateSlug });
    if (!template) return reply.code(404).send({ error: 'template_not_found' });
    const dispatchableSpecs = selectedSpecs.filter((spec) => spec.state === 'frozen');
    if (dispatchableSpecs.length > 0) {
      const dailyTokenBudget = await resolveDailyTokenBudget(orgId);
      if (!await tokenBudgetTracker.checkBudgetDurable(orgId, dailyTokenBudget)) {
        metrics.incrementTokenBudgetRejections();
        return reply.code(429).send({
          error: 'daily_token_budget_exceeded',
          dailyTokensUsed: await tokenBudgetTracker.getDailyUsageDurable(orgId),
          dailyTokenBudget,
        });
      }
    }

    const specInputs: OpenSpecInput[] = selectedSpecs.map((s) => ({
      changeKey: s.changeKey,
      title: s.title,
      proposalMarkdown: '',
      targetPaths: s.targetPaths,
      acceptanceCriteria: ['synced'],
      verificationCommands: ['synced'],
    }));
    const overlapConflicts = detectBatchPathOverlaps(specInputs);
    const wavePlan = planBatchExecutionWaves(specInputs);
    const waveIndexByChange = new Map<string, number>();
    for (const w of wavePlan.waves) {
      for (const ck of w.changeKeys) {
        waveIndexByChange.set(ck, w.waveIndex);
      }
    }

    const batchId = crypto.randomUUID();
    const enforceBarrier = body.enforceWaveBarrier !== false && wavePlan.waves.length > 1;
    const waveRunsMap = new Map<number, string[]>();
    const dispatched = [];

    for (const spec of dispatchableSpecs) {
      const waveIdx = waveIndexByChange.get(spec.changeKey) ?? 1;
      const specVerificationCommands =
        template.slug !== 'compose-demo' && spec.verificationCommands?.length
          ? spec.verificationCommands
          : undefined;
      const effectiveBackend =
        body.agentBackend ??
        body.backendOverride ??
        (template.slug !== 'compose-demo' && process.env.DEFAULT_AGENT_BACKEND
          ? (process.env.DEFAULT_AGENT_BACKEND as CoderBackendName)
          : undefined);
      const effectiveModel =
        body.agentModel?.trim() ||
        body.modelOverride?.trim() ||
        (template.slug !== 'compose-demo' ? process.env.DEFAULT_AGENT_MODEL?.trim() : undefined) ||
        undefined;
      const effectiveReviewerModel = body.reviewerModel?.trim() || undefined;
      const effectiveGatewayRoute = body.gatewayRoute?.trim() || undefined;
      const effectiveReviewerGatewayRoute = body.reviewerGatewayRoute?.trim() || undefined;
      const gatewayRouting = {
        gatewayRoute: effectiveGatewayRoute,
        wireApi: body.wireApi,
        reviewerGatewayRoute: effectiveReviewerGatewayRoute,
      };
      const created = await orchestrator.createRun({
        orgId,
        projectId: project.id,
        specId: spec.id,
        specChangeKey: spec.changeKey,
        specBundleSha: spec.bundleSha,
        template: withAgentGatewayRouting(template, gatewayRouting),
        requestKey: `batch:${spec.changeKey}:rev${spec.revision}:${Date.now()}:${crypto.randomBytes(3).toString('hex')}`,
        targetRef: `refs/heads/${project.defaultBranch}`,
        baseSha: body.baseSha ?? spec.sourceSha,
        initiatedBy: actor,
        waveMeta: enforceBarrier ? { batchId, waveIndex: waveIdx, blocked: waveIdx > 1 } : undefined,
        specMeta: {
          title: spec.title,
          targetPaths: spec.targetPaths,
          verificationCommands: specVerificationCommands,
        },
        agentOverride:
          effectiveBackend || effectiveModel || effectiveReviewerModel
            ? {
                backend: effectiveBackend,
                model: effectiveModel,
                reviewerModel: effectiveReviewerModel,
              }
            : undefined,
      });
      if (created.created && !orchestrator.isPostgres) {
        const detail = memScheduler.getRun(orgId, created.run.id);
        if (detail) applyGatewayRoutingToTaskInputs(detail.tasks, gatewayRouting);
      }
      metrics.incrementRunsDispatched();
      dispatched.push(created.run);
      const list = waveRunsMap.get(waveIdx) ?? [];
      list.push(created.run.id);
      waveRunsMap.set(waveIdx, list);
    }

    if (enforceBarrier) {
      orchestrator.registerBatchWaves(orgId, batchId, waveRunsMap);
    }
    emitOrgEvent(orgId, 'batch_dispatched', { batchId, count: dispatched.length });

    return reply.code(201).send({
      batchId,
      waveBarrierEnforced: enforceBarrier,
      dispatchedCount: dispatched.length,
      overlapConflicts,
      waves: wavePlan.waves,
      runs: dispatched,
    });
  });

  app.get('/api/v1/runs', async (request) => {
    const orgId = resolveOrgId(request);
    return { runs: await orchestrator.listRuns(orgId) };
  });

  app.get<{ Params: { id: string } }>('/api/v1/runs/:id', async (request, reply) => {
    const orgId = resolveOrgId(request);
    const detail = await orchestrator.getRun(orgId, request.params.id);
    if (!detail) return reply.code(404).send({ error: 'run_not_found' });
    return detail;
  });

  app.get<{
    Params: { id: string };
    Querystring: { generation?: string };
  }>('/api/v1/runs/:id/evidence', async (request, reply) => {
    const orgId = resolveOrgId(request);
    const detail = await orchestrator.getRun(orgId, request.params.id);
    if (!detail) return reply.code(404).send({ error: 'run_not_found' });

    let selectedGeneration = detail.run.generation;
    const rawGeneration = request.query.generation;
    if (rawGeneration !== undefined) {
      if (!/^[1-9][0-9]*$/.test(rawGeneration)) {
        return reply.code(400).send({ error: 'invalid_generation' });
      }
      const parsedGeneration = Number(rawGeneration);
      if (!Number.isSafeInteger(parsedGeneration)) {
        return reply.code(400).send({ error: 'invalid_generation' });
      }
      selectedGeneration = parsedGeneration;
    }

    const allEvidence = await publisher.listEvidenceDurable(orgId, detail.run.id);
    const availableGenerations = [
      ...new Set([
        ...detail.tasks.map((task) => task.generation),
        ...allEvidence.map((evidence) => evidence.generation),
        detail.run.generation,
      ]),
    ].sort((left, right) => left - right);
    const view = await publisher.buildEvidenceViewDurable(orgId, detail.run.id, selectedGeneration);
    return {
      run: detail.run,
      tasks: detail.tasks.filter((task) => task.generation === selectedGeneration),
      ...view,
      selectedGeneration,
      availableGenerations,
      auditEvents: await publisher.listAuditEventsDurable(orgId, detail.run.id),
    };
  });

  // Live org-scoped SSE stream for Fleet Console real-time push
  app.get('/api/v1/events', async (request, reply) => {
    const orgId = resolveOrgId(request);
    reply.hijack();
    reply.raw.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
    });
    reply.raw.write(`event: connected\ndata: ${JSON.stringify({ orgId, timestamp: new Date().toISOString() })}\n\n`);
    const onEvent = (evt: { type: string; payload: Record<string, unknown>; timestamp: string }) => {
      reply.raw.write(`event: ${evt.type}\ndata: ${JSON.stringify(evt)}\n\n`);
    };
    const heartbeat = setInterval(() => {
      reply.raw.write(`: heartbeat\n\n`);
    }, 20_000);
    eventBus.on(`org:${orgId}`, onEvent);
    request.raw.on('close', () => {
      clearInterval(heartbeat);
      eventBus.off(`org:${orgId}`, onEvent);
    });
  });

  // Live SSE stream for Fleet Tower (014)
  app.get<{ Params: { id: string } }>('/api/v1/runs/:id/events', async (request, reply) => {
    const orgId = resolveOrgId(request);
    const detail = await orchestrator.getRun(orgId, request.params.id);
    if (!detail) return reply.code(404).send({ error: 'run_not_found' });
    const auditEvents = await publisher.listAuditEventsDurable(orgId, detail.run.id);
    reply.header('content-type', 'text/event-stream');
    reply.header('cache-control', 'no-cache');
    const payload = JSON.stringify({ run: detail.run, tasks: detail.tasks, auditEvents });
    return reply.send(`event: snapshot\ndata: ${payload}\n\n`);
  });

  // Operational run controls: Cancel / Retry / Rebase (014/015)
  app.post<{ Params: { id: string } }>('/api/v1/runs/:id/cancel', async (request, reply) => {
    const orgId = resolveOrgId(request);
    const actor = resolveActor(request);
    const body = unwrapBody<{ reason?: string }>(request.body);
    const res = await orchestrator.cancelRun(orgId, request.params.id, body?.reason);
    if (!res.ok) return reply.code(409).send({ error: res.reason });
    publisher.appendAudit({
      orgId,
      runId: request.params.id,
      eventType: 'run_cancelled',
      actorSubject: actor,
      payload: { reason: body?.reason ?? 'cancelled_by_operator' },
    });
    return { ok: true, run: res.run };
  });

  app.post<{ Params: { id: string } }>('/api/v1/runs/:id/retry', async (request, reply) => {
    const orgId = resolveOrgId(request);
    const actor = resolveActor(request);
    const res = await orchestrator.retryRun(orgId, request.params.id);
    if (!res.ok) return reply.code(409).send({ error: res.reason });
    publisher.appendAudit({
      orgId,
      runId: request.params.id,
      eventType: 'run_retried',
      actorSubject: actor,
      payload: { generation: res.run.generation },
    });
    return { ok: true, run: res.run };
  });

  app.post<{ Params: { id: string } }>('/api/v1/runs/:id/rebase', async (request, reply) => {
    const orgId = resolveOrgId(request);
    const actor = resolveActor(request);
    const body = unwrapBody<{ newBaseSha: string }>(request.body);
    if (!body?.newBaseSha || !/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(body.newBaseSha)) {
      return reply.code(400).send({ error: 'invalid_new_base_sha' });
    }
    const res = await orchestrator.rebaseRun(orgId, request.params.id, body.newBaseSha);
    if (!res.ok) return reply.code(409).send({ error: res.reason });
    await publisher.markPullRequestState(orgId, request.params.id, res.previousGeneration, 'stale');
    publisher.appendAudit({
      orgId,
      runId: request.params.id,
      eventType: 'run_rebased',
      actorSubject: actor,
      payload: {
        previousGeneration: res.previousGeneration,
        generation: res.run.generation,
        newBaseSha: body.newBaseSha,
      },
    });
    return { ok: true, previousGeneration: res.previousGeneration, run: res.run };
  });

  async function executePublicationForRun(input: {
    orgId: string;
    runId: string;
    actor: string;
    expectedHeadSha: string;
    approvalRecId: string;
  }) {
    const detail = await orchestrator.getRun(input.orgId, input.runId);
    if (!detail) {
      throw Object.assign(new Error('run_not_found'), { statusCode: 404 });
    }
    const project = await specStore.getProject(input.orgId, detail.run.projectId);
    const allSpecs = await specStore.listSpecRevisions(input.orgId, detail.run.projectId, { latestOnly: false });
    const spec = allSpecs.find((s) => s.id === detail.run.specId);
    const genEvidence = await publisher.listEvidenceDurable(input.orgId, detail.run.id, detail.run.generation);
    const candidate = genEvidence.find(
      (e) =>
        e.kind === 'candidate' &&
        e.headSha === input.expectedHeadSha &&
        e.diffSha === detail.run.diffSha,
    );
    const verifications = genEvidence.filter(
      (e) =>
        e.kind === 'verification' &&
        e.headSha === input.expectedHeadSha &&
        e.diffSha === detail.run.diffSha,
    );
    const verifyTasks = detail.tasks.filter((t) => t.kind === 'script');

    if (!project || !spec || !candidate || !detail.run.diffSha) {
      throw Object.assign(new Error('missing_candidate_or_project_for_publish'), { statusCode: 412 });
    }

    const template = await orchestrator.findTemplate(input.orgId, { templateId: detail.run.templateId });
    const templateDigest = template?.definitionSha ?? detail.run.inputSha;
    const policyDigest = crypto
      .createHash('sha256')
      .update(JSON.stringify({ templateId: detail.run.templateId, requiredGates: verifyTasks.map((t) => t.nodeKey) }))
      .digest('hex');
    const toolchainDigest = crypto
      .createHash('sha256')
      .update(
        JSON.stringify(
          verifications.map((v) => ({
            taskId: v.taskId,
            commands: v.payload?.commands ?? [],
            image: v.payload?.toolchainImage ?? 'sandbox-default',
          })),
        ),
      )
      .digest('hex');

    const attestationPayload: AttestationPayload = {
      orgId: input.orgId,
      projectId: project.id,
      runId: detail.run.id,
      generation: detail.run.generation,
      specDigest: spec.bundleSha,
      templateDigest,
      policyDigest,
      baseSha: detail.run.baseSha,
      headSha: input.expectedHeadSha,
      diffSha: detail.run.diffSha,
      candidateBundleDigest: candidate.objectSha,
      toolchainDigest,
      gateReports: verifyTasks.map((vt) => {
        const rec = verifications.find((v) => v.taskId === vt.id);
        return {
          nodeKey: vt.nodeKey,
          exitCode: typeof rec?.payload?.exitCode === 'number' ? rec.payload.exitCode : 1,
          reportDigest: rec?.objectSha ?? '0'.repeat(64),
        };
      }),
      approvalEvidenceIds: [input.approvalRecId],
    };

    const pubTask = detail.tasks.find((t) => t.kind === 'system');
    const { record: attRec } = await publisher.signAndStoreAttestation({
      taskId: pubTask?.id ?? detail.run.id,
      leaseEpoch: 1,
      payload: attestationPayload,
    });

    const adapter = forgeRegistry.get(project.forgeKind);
    const pullRequest = await publisher.publishIdempotently({
      orgId: input.orgId,
      projectId: project.id,
      runId: detail.run.id,
      generation: detail.run.generation,
      repo: {
        forgeKind: project.forgeKind,
        instance: project.forgeInstance,
        id: project.forgeRepoId,
      },
      sourceRef: detail.run.sourceRef,
      targetRef: detail.run.targetRef,
      baseSha: detail.run.baseSha,
      expectedHeadSha: input.expectedHeadSha,
      expectedDiffSha: detail.run.diffSha,
      requiredGateNodeKeys: verifyTasks.map((t) => t.nodeKey),
      requireHumanApproval: true,
      title: `feat(${spec.changeKey}): ${spec.title}`,
      specChangeKey: spec.changeKey,
      sourceSha: spec.sourceSha,
      candidateBundleUri: candidate.objectUri,
      candidateBundleDigest: candidate.objectSha,
      attestationRecord: attRec,
      attestationPayload,
      adapter,
      actorSubject: input.actor,
    });
    await deliveryPlanOrchestrator.handleRunLifecycleEvent({
      orgId: input.orgId,
      runId: input.runId,
      kind: 'pr_attested',
      headSha: pullRequest.headSha,
      reviewUrl: pullRequest.url,
      actor: input.actor,
    });

    if (pubTask) {
      const claimedPub = await orchestrator.claimSpecificSystemTask({
        orgId: input.orgId,
        runId: detail.run.id,
        taskId: pubTask.id,
        workerId: 'control-plane-publisher',
      });
      if (claimedPub && claimedPub.task.id === pubTask.id) {
        await orchestrator.completeTask({
          orgId: input.orgId,
          runId: detail.run.id,
          taskId: pubTask.id,
          generation: pubTask.generation,
          leaseEpoch: claimedPub.task.leaseEpoch,
          leaseOwner: 'control-plane-publisher',
          status: 'succeeded',
          headSha: input.expectedHeadSha,
          diffSha: detail.run.diffSha,
        });
      }
    }

    metrics.incrementPrsPublished();
    return pullRequest;
  }

  app.post<{ Params: { id: string } }>('/api/v1/runs/:id/approve', async (request, reply) => {
    const orgId = resolveOrgId(request);
    const actor = resolveActor(request);
    if (authMode === 'oidc') {
      const id = verifiedIdentities.get(request);
      if (!id || !hasRequiredRole(id, 'approver')) {
        return reply.code(403).send({ error: 'approver_role_required' });
      }
    }
    const body = unwrapBody<{
      expectedGeneration: number;
      expectedHeadSha: string;
      expectedDiffSha?: string;
      publishNow?: boolean;
      codeownersText?: string;
    }>(request.body);

    const detail = await orchestrator.getRun(orgId, request.params.id);
    if (!detail) return reply.code(404).send({ error: 'run_not_found' });

    if (enforceSod && detail.run.initiatedBy && detail.run.initiatedBy === actor) {
      return reply.code(403).send({
        error: 'segregation_of_duties_violation',
        message: 'Run initiator cannot self-approve publication.',
      });
    }

    if (detail.run.diffSha && body.expectedDiffSha !== detail.run.diffSha) {
      return reply.code(412).send({
        error: 'diff_sha_mismatch',
        message: 'expectedDiffSha is required and must match the attested candidate diff_sha.',
      });
    }

    // Optional CODEOWNERS enforcement (014)
    if (body.codeownersText) {
      const view = await publisher.buildEvidenceViewDurable(orgId, detail.run.id, detail.run.generation);
      const changedFiles = view.parsedDiff.map((f) => f.newPath);
      const requiredOwners = resolveRequiredApprovers(body.codeownersText, changedFiles);
      if (requiredOwners.length > 0 && !requiredOwners.includes(actor) && !requiredOwners.includes(`@${actor}`)) {
        return reply.code(403).send({
          error: 'codeowners_approval_required',
          requiredApprovers: requiredOwners,
        });
      }
    }

    const res = await orchestrator.resolveHumanGate({
      orgId,
      runId: detail.run.id,
      approved: true,
      expectedGeneration: body.expectedGeneration,
      expectedHeadSha: body.expectedHeadSha,
      expectedDiffSha: body.expectedDiffSha,
      actor,
    });
    if (!res.ok) return reply.code(412).send({ error: res.reason });

    const gateTask = detail.tasks.find((t) => t.kind === 'human_gate');
    const approvalRec = await publisher.recordEvidenceDurable({
      orgId,
      runId: detail.run.id,
      taskId: gateTask?.id ?? detail.run.id,
      generation: detail.run.generation,
      leaseEpoch: 0,
      kind: 'approval',
      slot: `approval-g${detail.run.generation}`,
      headSha: body.expectedHeadSha,
      diffSha: detail.run.diffSha,
      payload: { approvedBy: actor, headSha: body.expectedHeadSha, diffSha: detail.run.diffSha },
    });
    publisher.appendAudit({
      orgId,
      runId: detail.run.id,
      eventType: 'human_gate_approved',
      actorSubject: actor,
      payload: { generation: detail.run.generation, headSha: body.expectedHeadSha, approvalId: approvalRec.id },
    });

    let pullRequest = null;
    if (body.publishNow) {
      try {
        pullRequest = await executePublicationForRun({
          orgId,
          runId: detail.run.id,
          actor,
          expectedHeadSha: body.expectedHeadSha,
          approvalRecId: approvalRec.id,
        });
      } catch (err) {
        const status = (err as { statusCode?: number }).statusCode ?? 500;
        return reply.code(status).send({
          error: err instanceof Error ? err.message : String(err),
          recoverable: true,
          reconcileEndpoint: `/api/v1/runs/${detail.run.id}/reconcile-publish`,
        });
      }
    }

    const updated = await orchestrator.getRun(orgId, detail.run.id);
    return { ok: true, run: updated?.run ?? res.run, approvalEvidenceId: approvalRec.id, pullRequest };
  });

  // 012: Recoverable idempotent publish reconciliation after approval if Forge timed out
  app.post<{ Params: { id: string } }>('/api/v1/runs/:id/reconcile-publish', async (request, reply) => {
    const orgId = resolveOrgId(request);
    const actor = resolveActor(request);
    const detail = await orchestrator.getRun(orgId, request.params.id);
    if (!detail) return reply.code(404).send({ error: 'run_not_found' });
    if (!detail.run.headSha) return reply.code(412).send({ error: 'missing_head_sha' });
    const genEvidence = await publisher.listEvidenceDurable(orgId, detail.run.id, detail.run.generation);
    const approvalRec = genEvidence.find(
      (e) => e.kind === 'approval' && e.headSha === detail.run.headSha && e.diffSha === detail.run.diffSha,
    );
    if (!approvalRec) {
      return reply.code(412).send({ error: 'missing_matching_approval_evidence' });
    }
    try {
      const pullRequest = await executePublicationForRun({
        orgId,
        runId: detail.run.id,
        actor,
        expectedHeadSha: detail.run.headSha,
        approvalRecId: approvalRec.id,
      });
      const updated = await orchestrator.getRun(orgId, detail.run.id);
      return { ok: true, run: updated?.run ?? detail.run, pullRequest };
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode ?? 500;
      return reply.code(status).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post<{ Params: { id: string } }>('/api/v1/runs/:id/reject', async (request, reply) => {
    const orgId = resolveOrgId(request);
    const actor = resolveActor(request);
    if (authMode === 'oidc') {
      const id = verifiedIdentities.get(request);
      if (!id || !hasRequiredRole(id, 'approver')) {
        return reply.code(403).send({ error: 'approver_role_required' });
      }
    }
    const body = unwrapBody<{ expectedGeneration: number; expectedHeadSha: string; reason?: string }>(
      request.body,
    );
    const res = await orchestrator.resolveHumanGate({
      orgId,
      runId: request.params.id,
      approved: false,
      expectedGeneration: body.expectedGeneration,
      expectedHeadSha: body.expectedHeadSha,
      actor,
      reason: body.reason,
    });
    if (!res.ok) return reply.code(412).send({ error: res.reason });
    publisher.appendAudit({
      orgId,
      runId: request.params.id,
      eventType: 'human_gate_rejected',
      actorSubject: actor,
      payload: { generation: body.expectedGeneration, headSha: body.expectedHeadSha, reason: body.reason },
    });
    return { ok: true, run: res.run };
  });

  app.post('/api/v1/worker/claim', async (request) => {
    const body = unwrapBody<{ workerId: string; orgId?: string; leaseSeconds?: number }>(request.body);
    const claimed = await orchestrator.claimNextTask({
      workerId: body.workerId,
      orgId: body.orgId,
      leaseSeconds: body.leaseSeconds,
    });
    if (!claimed) return { claimed: null };
    metrics.incrementWorkerClaims();
    const project = await specStore.getProject(claimed.run.orgId, claimed.run.projectId);
    const evidence = await publisher.listEvidenceDurable(
      claimed.run.orgId,
      claimed.run.id,
      claimed.run.generation,
    );
    const candidateEvidence = evidence.find((e) => e.kind === 'candidate');
    const prevEvidence =
      claimed.run.generation > 1
        ? await publisher.listEvidenceDurable(
            claimed.run.orgId,
            claimed.run.id,
            claimed.run.generation - 1,
          )
        : [];
    const prevCandidateEvidence =
      claimed.run.generation > 1
        ? prevEvidence.find((e) => e.kind === 'candidate')
        : undefined;
    const effectiveCandidate = candidateEvidence ?? prevCandidateEvidence;
    const issueIntakeId = claimed.run.issueIntakeId;
    let specAuthoringContext: ReturnType<
      typeof enrichSpecAuthoringClaimContext
    > | null = null;
    if (claimed.run.runKind === 'spec_authoring' && issueIntakeId) {
      const intake = await issueIntakeRepository.getIntake(
        claimed.run.orgId,
        issueIntakeId,
      );
      if (!intake) {
        throw new Error('Spec authoring issue intake was not found');
      }
      const existingChangeKeys = (
        await specStore.listSpecRevisions(
          claimed.run.orgId,
          claimed.run.projectId,
          { latestOnly: true },
        )
      ).map((spec) => spec.changeKey);
      specAuthoringContext = enrichSpecAuthoringClaimContext({
        claimed,
        intake,
        evidence,
        existingChangeKeys,
      });
    }
    const lintInput =
      specAuthoringContext &&
      claimed.task.input.role === 'lint_spec' &&
      !Object.prototype.hasOwnProperty.call(claimed.task.input, 'existingChangeKeys')
        ? {
            ...claimed.task.input,
            existingChangeKeys: specAuthoringContext.existingChangeKeysForLint,
          }
        : claimed.task.input;
    const isCrossReviewClaim =
      claimed.task.nodeKey === 'cross_review' || Boolean(claimed.task.input.readOnly);
    let reviewInput = lintInput;
    if (isCrossReviewClaim) {
      const detail = await orchestrator.getRun(claimed.run.orgId, claimed.run.id);
      const implementTask = detail?.tasks.find((task) => task.nodeKey === 'implement');
      const implementerBackend = implementTask?.input.backend;
      const implementerModel = implementTask?.input.model;
      const verifyEvidence = evidence.find(
        (candidate) =>
          candidate.generation === claimed.run.generation &&
          candidate.kind === 'verification' &&
          candidate.slot.startsWith('verify-'),
      );
      reviewInput = {
        ...lintInput,
        ...(typeof implementerBackend === 'string'
          ? { implementerBackend: implementerBackend as CoderBackendName }
          : {}),
        ...(typeof implementerModel === 'string'
          ? { implementerModel }
          : {}),
        ...(verifyEvidence
          ? {
              offlineVerificationSummary: {
                slot: verifyEvidence.slot,
                generation: verifyEvidence.generation,
                headSha: verifyEvidence.headSha,
                diffSha: verifyEvidence.diffSha,
                exitCode: verifyEvidence.payload?.exitCode,
                commands: verifyEvidence.payload?.commands,
                toolchainImage: verifyEvidence.payload?.toolchainImage,
                antiLaziness: verifyEvidence.payload?.antiLaziness,
                logs:
                  typeof verifyEvidence.payload?.logs === 'string'
                    ? verifyEvidence.payload.logs.slice(-4000)
                    : undefined,
              },
            }
          : {}),
      };
    }

    // Rework feedback loop: on generation > 1, attach failed verification/review logs from g-1
    // so the fresh-context coding agent can fix the exact failing checks deterministically.
    let previousFailureFeedback: Array<{
      generation: number;
      kind: string;
      slot: string;
      failureCode?: string;
      exitCode?: number;
      commands?: string[];
      logs?: string;
      summary?: string;
      comments?: ReviewCommentInput[];
    }> = [];
    if (claimed.run.generation > 1) {
      const prevGen = claimed.run.generation - 1;
      previousFailureFeedback = prevEvidence
        .filter((e) => e.kind === 'verification')
        .filter((e) => {
          const exitCode = e.payload?.exitCode;
          const approved = e.payload?.approved;
          return (typeof exitCode === 'number' && exitCode !== 0) || approved === false || Boolean(e.payload?.failureCode);
        })
        .map((e) => {
          const isHumanReview = e.slot.startsWith('human-review-');
          const comments = Array.isArray(e.payload?.comments)
            ? (e.payload.comments as ReviewCommentInput[])
            : [];
          return {
            generation: prevGen,
            kind: isHumanReview
              ? 'human_review'
              : e.slot.startsWith('review-')
                ? 'review'
                : e.kind,
            slot: e.slot,
            failureCode: typeof e.payload?.failureCode === 'string' ? e.payload.failureCode : undefined,
            exitCode: typeof e.payload?.exitCode === 'number' ? e.payload.exitCode : undefined,
            commands: Array.isArray(e.payload?.commands) ? (e.payload.commands as string[]) : undefined,
            logs: typeof e.payload?.logs === 'string' ? e.payload.logs.slice(0, 8000) : undefined,
            ...(typeof e.payload?.summary === 'string'
              ? { summary: e.payload.summary.slice(0, 8000) }
              : {}),
            ...(comments.length > 0 ? { comments } : {}),
          };
        });
    }

    return {
      claimed: {
        ...claimed,
        project,
        task: {
          ...claimed.task,
          input: reviewInput,
        },
        candidateBundleUri: effectiveCandidate?.objectUri ?? null,
        candidateBundleDigest: effectiveCandidate?.objectSha ?? null,
        previousFailureFeedback,
        ...(specAuthoringContext
          ? {
              issueSnapshot: specAuthoringContext.issueSnapshot,
              triageReport: specAuthoringContext.triageReport,
              upstreamOutputs: specAuthoringContext.upstreamOutputs,
            }
          : {}),
      },
    };
  });

  app.post('/api/v1/worker/logs', async (request, reply) => {
    const body = unwrapBody<Record<string, unknown> | null>(request.body);
    const fields = ['orgId', 'runId', 'taskId', 'leaseOwner', 'stage', 'chunk'];
    if (!body || fields.some((key) => typeof body[key] !== 'string' || !body[key]) ||
        !Number.isSafeInteger(body.generation) || Number(body.generation) < 1 ||
        !Number.isSafeInteger(body.leaseEpoch) || Number(body.leaseEpoch) < 1) {
      return reply.code(400).send({ error: 'invalid_worker_log' });
    }
    const orgId = body.orgId as string;
    const runId = body.runId as string;
    const detail = await orchestrator.getRun(orgId, runId);
    if (!detail) return reply.code(404).send({ error: 'run_not_found' });
    const task = detail.tasks.find((candidate) => candidate.id === body.taskId);
    if (!task || detail.run.generation !== body.generation || task.generation !== body.generation ||
        task.leaseEpoch !== body.leaseEpoch || task.leaseOwner !== body.leaseOwner) {
      return reply.code(409).send({ error: 'stale_worker_log' });
    }
    const entry = Object.fromEntries(
      [...fields, 'generation', 'leaseEpoch'].map((key) => [key, body[key]]),
    );
    entry.timestamp = new Date().toISOString();
    entry.traceId = traceContexts.get(request)?.traceId ?? resolveTraceContext().traceId;
    const bytes = Buffer.byteLength(JSON.stringify(entry), 'utf8');
    if (bytes > 64 * 1024) return reply.code(413).send({ error: 'worker_log_too_large' });
    await runLogStore.append(orgId, runId, entry);
    emitOrgEvent(orgId, 'task_log', entry);
    return { ok: true };
  });

  app.get<{ Params: { id: string } }>('/api/v1/runs/:id/logs', async (request, reply) => {
    const orgId = resolveOrgId(request);
    const detail = await orchestrator.getRun(orgId, request.params.id);
    if (!detail) return reply.code(404).send({ error: 'run_not_found' });
    return {
      runId: detail.run.id,
      entries: await runLogStore.getEntries(orgId, detail.run.id),
    };
  });

  app.post('/api/v1/worker/heartbeat', async (request, reply) => {
    const body = unwrapBody<{
      orgId: string;
      runId: string;
      taskId: string;
      generation: number;
      leaseEpoch: number;
      leaseOwner: string;
      leaseSeconds?: number;
    }>(request.body);
    const res = await orchestrator.heartbeatLease(body);
    if (!res.ok) return reply.code(409).send(res);
    return res;
  });

  app.post('/api/v1/worker/complete', async (request, reply) => {
    const body = unwrapBody<{
      orgId: string;
      runId: string;
      taskId: string;
      generation: number;
      leaseEpoch: number;
      leaseOwner: string;
      status: 'succeeded' | 'failed';
      failureCode?: string;
      failureFingerprint?: string;
      headSha?: string;
      diffSha?: string;
      unifiedDiff?: string;
      bundleDigest?: string;
      bundleUri?: string;
      exitCode?: number;
      output?: Record<string, unknown>;
      tokenUsage?: {
        totalTokens?: number;
        inputTokens?: number;
        outputTokens?: number;
        promptTokens?: number;
        completionTokens?: number;
      };
    }>(request.body);

    const preDetail = await orchestrator.getRun(body.orgId, body.runId);
    const preTask = preDetail?.tasks.find((t) => t.id === body.taskId);
    if (preTask?.kind === 'script' && body.status === 'succeeded') {
      if (typeof body.exitCode !== 'number' || body.exitCode !== 0) {
        return reply.code(400).send({
          ok: false,
          reason: 'script_exit_code_required_zero',
          message: 'Verification script completion with status=succeeded must provide explicit exitCode === 0.',
        });
      }
      if (!body.headSha || !body.diffSha) {
        return reply.code(400).send({
          ok: false,
          reason: 'script_sha_binding_required',
          message: 'Verification script completion must report exact verified headSha and diffSha.',
        });
      }
    }

    const res = await orchestrator.completeTask(body);
    if (!res.ok) return reply.code(409).send(res);
    const tokensConsumed = reportedTokenUsage(body.tokenUsage);
    if (tokensConsumed !== null) {
      await tokenBudgetTracker.recordUsageDurable(body.orgId, tokensConsumed);
      metrics.recordTokenUsage(body.orgId, tokensConsumed);
    }

    const detail = await orchestrator.getRun(body.orgId, body.runId);
    const task = detail?.tasks.find((t) => t.id === body.taskId);
    const effectiveHeadSha = body.headSha ?? preDetail?.run.headSha ?? null;
    const effectiveDiffSha = body.diffSha ?? preDetail?.run.diffSha ?? null;

    if (body.status === 'succeeded' && body.headSha && body.diffSha) {
      if (task?.kind === 'agent' && (task.nodeKey === 'cross_review' || task.input?.readOnly)) {
        await publisher.recordEvidenceDurable({
          orgId: body.orgId,
          runId: body.runId,
          taskId: body.taskId,
          generation: body.generation,
          leaseEpoch: body.leaseEpoch,
          kind: 'verification',
          slot: `review-${task.nodeKey}`,
          headSha: body.headSha,
          diffSha: body.diffSha,
          payload: { ...(body.output ?? {}), approved: true, exitCode: 0 },
        });
      } else if (task?.kind === 'agent' && body.unifiedDiff) {
        await publisher.recordEvidenceDurable({
          orgId: body.orgId,
          runId: body.runId,
          taskId: body.taskId,
          generation: body.generation,
          leaseEpoch: body.leaseEpoch,
          kind: 'candidate',
          slot: `candidate-${task.nodeKey}`,
          headSha: body.headSha,
          diffSha: body.diffSha,
          objectSha: body.bundleDigest ?? body.diffSha,
          objectUri: body.bundleUri,
          payload: { unifiedDiff: body.unifiedDiff },
        });
      } else if (task?.kind === 'script') {
        const verifiedExitCode = typeof body.exitCode === 'number' ? body.exitCode : 1;
        await publisher.recordEvidenceDurable({
          orgId: body.orgId,
          runId: body.runId,
          taskId: body.taskId,
          generation: body.generation,
          leaseEpoch: body.leaseEpoch,
          kind: 'verification',
          slot: `verify-${task.nodeKey}`,
          headSha: body.headSha,
          diffSha: body.diffSha,
          payload: { ...(body.output ?? {}), exitCode: verifiedExitCode },
        });
      }
    } else if (body.status === 'failed' && task) {
      // Preserve failed verification / cross-review evidence in append-only artifacts_evidence
      // so both Screen 4 audit inspection AND generation+1 rework feedback receive exact logs.
      const isCrossReview = task.nodeKey === 'cross_review' || Boolean(task.input?.readOnly);
      if (task.kind === 'script' || isCrossReview) {
        await publisher.recordEvidenceDurable({
          orgId: body.orgId,
          runId: body.runId,
          taskId: body.taskId,
          generation: body.generation,
          leaseEpoch: body.leaseEpoch,
          kind: 'verification',
          slot: `${isCrossReview ? 'review' : 'verify'}-${task.nodeKey}`,
          headSha: effectiveHeadSha,
          diffSha: effectiveDiffSha,
          payload: {
            ...(body.output ?? {}),
            exitCode: typeof body.exitCode === 'number' ? body.exitCode : 1,
            failureCode: body.failureCode ?? 'task_failed',
            approved: isCrossReview ? false : undefined,
          },
        });
      }
    }

    let eventRunState = res.run.state;
    let eventAction = res.action;
    if (detail?.run.runKind === 'spec_authoring' && body.status === 'succeeded') {
      const freshDetail = await orchestrator.getRun(body.orgId, body.runId);
      if (!freshDetail) {
        throw new Error('Spec authoring run disappeared before system task execution');
      }
      const project = await specStore.getProject(freshDetail.run.orgId, freshDetail.run.projectId);
      if (!project) {
        throw new Error('Spec authoring project was not found');
      }
      const systemTaskResult = await executeSpecAuthoringSystemTask({
        orchestrator,
        publisher,
        issueIntakeRepository,
        adapter: forgeRegistry.get(project.forgeKind),
        project,
        detail: freshDetail,
        completedTaskOutput: body.output,
        appendAudit: (entry) => publisher.appendAudit(entry),
        emitOrgEvent,
      });
      const postSystemDetail = await orchestrator.getRun(body.orgId, body.runId);
      if (!postSystemDetail) {
        throw new Error('Spec authoring run disappeared after system task execution');
      }
      eventRunState = postSystemDetail.run.state;
      if (systemTaskResult.handled) {
        eventAction = systemTaskResult.action;
      }
      if (
        systemTaskResult.handled &&
        systemTaskResult.action === 'spec_pr_published' &&
        systemTaskResult.pullRequest
      ) {
        await deliveryPlanOrchestrator.handleRunLifecycleEvent({
          orgId: body.orgId,
          runId: body.runId,
          kind: 'pr_attested',
          headSha: systemTaskResult.pullRequest.headSha,
          reviewUrl: systemTaskResult.pullRequest.url,
          actor: 'control-plane-publisher',
        });
      }
    }
    if (eventRunState === 'failed') {
      await deliveryPlanOrchestrator.handleRunLifecycleEvent({
        orgId: body.orgId,
        runId: body.runId,
        kind: 'failed',
        actor: 'control-plane-worker',
      });
    }

    emitOrgEvent(body.orgId, 'run_updated', {
      runId: body.runId,
      taskId: body.taskId,
      status: body.status,
      action: eventAction,
      runState: eventRunState,
      generation: res.run.generation,
    });

    return res;
  });

  app.post('/api/v1/admin/reap-leases', async () => {
    return reapExpiredLeasesInternal();
  });

  // 016: Cross-model adversarial review gate evaluation endpoint
  app.post('/api/v1/review/evaluate', async (request, reply) => {
    const body = unwrapBody<{
      implementerBackend: CoderBackendName;
      reviewerBackend: CoderBackendName;
      implementerModelRoute?: string;
      reviewerModelRoute?: string;
      requireDifferentBackend?: boolean;
      rawOutput: string;
    }>(request.body);
    try {
      const report = parseCrossModelReview(body.rawOutput);
      const gate = evaluateCrossModelGate({
        implementerBackend: body.implementerBackend,
        reviewerBackend: body.reviewerBackend,
        implementerModelRoute: body.implementerModelRoute,
        reviewerModelRoute: body.reviewerModelRoute,
        requireDifferentBackend: body.requireDifferentBackend !== false,
        report,
      });
      return { report, gate };
    } catch (err) {
      return reply.code(400).send({
        error: 'invalid_review_output',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  });

  // 016: Issue -> OpenSpec Draft PR Compiler endpoint
  app.post('/api/v1/specs/compile-issue', async (request) => {
    const body = unwrapBody<IssueCompileInput>(request.body);
    return compileIssueToOpenSpecDraft(body);
  });

  async function processIssueIntakeWebhook(input: {
    event: ForgeEvent;
    project: ProjectRecord;
    adapter: GitForgeAdapter;
    deliveryEventKey: string;
  }): Promise<Record<string, unknown>> {
    const { event, project, adapter } = input;
    const issueNumber = event.issueNumber?.trim();
    const repo = {
      forgeKind: event.forgeKind,
      instance: event.instance,
      id: event.repoId,
    };
    const existingIntake = issueNumber
      ? await issueIntakeRepository.findByExternalIssue(
          project.orgId,
          project.id,
          'forge_issue',
          issueNumber,
        )
      : null;
    const activeSpecAuthoringRun = existingIntake
      ? (await orchestrator.listRuns(project.orgId)).some(
          (run) =>
            run.runKind === 'spec_authoring' &&
            run.issueIntakeId === existingIntake.id &&
            !['published', 'failed', 'cancelled'].includes(run.state),
        )
      : false;

    if (
      event.type === 'issue_comment_created' &&
      existingIntake?.phase === 'awaiting_clarification'
    ) {
      const actorAccess = event.actor && adapter.readActorAccess
        ? await adapter.readActorAccess(repo, event.actor).catch(() => undefined)
        : undefined;
      const resume = evaluateClarificationResume({
        phase: existingIntake.phase,
        clarificationsLeft: existingIntake.clarificationsLeft,
        commentBody: event.commentBody,
        actorAccess,
      });
      appendIssueIntakeAudit({
        orgId: project.orgId,
        eventKey: `issue-clarification:${input.deliveryEventKey}`,
        eventType: resume.allowed
          ? 'issue_clarification_resumed'
          : 'issue_clarification_resume_denied',
        actorSubject: actorAccess?.login ?? event.actor?.login ?? 'forge-webhook',
        payload: {
          projectId: project.id,
          issueNumber,
          intakeId: existingIntake.id,
          allowed: resume.allowed,
          reason: resume.reason,
          command: resume.command,
          clarificationsLeft: resume.clarificationsLeft,
          runsCreated: 0,
        },
      });
      if (!resume.allowed) {
        return {
          accepted: false,
          synced: false,
          intakeId: existingIntake.id,
          intakePhase: existingIntake.phase,
          clarificationResume: resume,
          runsCreated: 0,
          error: 'clarification_resume_denied',
        };
      }

      const updated = await issueIntakeRepository.updateTriageState({
        orgId: project.orgId,
        intakeId: existingIntake.id,
        clarificationsLeft: resume.clarificationsLeft,
        metadata: {
          ...existingIntake.metadata,
          clarificationResume: {
            command: resume.command,
            clarificationsLeft: resume.clarificationsLeft,
            commentId: event.commentId,
          },
        },
      });
      const transitioned = updated
        ? await issueIntakeRepository.transitionPhase({
            orgId: project.orgId,
            intakeId: existingIntake.id,
            expectedPhase: 'awaiting_clarification',
            nextPhase: 'spec_authoring',
          })
        : null;
      if (!updated || !transitioned) {
        appendIssueIntakeAudit({
          orgId: project.orgId,
          eventKey: `issue-clarification-conflict:${input.deliveryEventKey}`,
          eventType: 'issue_clarification_resume_failed',
          actorSubject: actorAccess?.login ?? event.actor?.login ?? 'forge-webhook',
          payload: {
            intakeId: existingIntake.id,
            reason: !updated ? 'intake_update_failed' : 'phase_conflict',
            runsCreated: 0,
          },
        });
        return {
          accepted: false,
          synced: false,
          intakeId: existingIntake.id,
          clarificationResume: resume,
          runsCreated: 0,
          error: 'issue_intake_phase_conflict',
          statusCode: 409,
        };
      }
      return {
        accepted: true,
        synced: false,
        intakeId: transitioned.id,
        intakePhase: transitioned.phase,
        clarificationResume: resume,
        runsCreated: 0,
      };
    }

    const admission = await evaluateIssueIntakeAdmission({
      event,
      repo,
      adapter,
      hasActiveSpecAuthoringRun: activeSpecAuthoringRun,
      allowAutoTriageOnOpen: false,
    });
    appendIssueIntakeAudit({
      orgId: project.orgId,
      eventKey: `issue-admission:${input.deliveryEventKey}`,
      eventType: 'issue_intake_admission_evaluated',
      actorSubject: event.actor?.login ?? 'forge-webhook',
      payload: {
        projectId: project.id,
        issueNumber,
        action: event.type === 'issue_opened' ? 'triage' : undefined,
        allowed: admission.allowed,
        admissionReason: admission.reason,
        admissionAction: admission.action,
        actorType: admission.actorAccess?.actorType,
        permission: admission.actorAccess?.permission,
        runsCreated: 0,
      },
    });
    if (!admission.allowed) {
      return {
        accepted: true,
        synced: false,
        issueIntakeAdmission: admission,
        intakeId: existingIntake?.id ?? null,
        runsCreated: 0,
      };
    }

    if (!issueNumber || !adapter.readIssue) {
      appendIssueIntakeAudit({
        orgId: project.orgId,
        eventKey: `issue-snapshot:${input.deliveryEventKey}`,
        eventType: 'issue_intake_snapshot_failed',
        actorSubject: event.actor?.login ?? 'forge-webhook',
        payload: {
          projectId: project.id,
          issueNumber,
          reason: !issueNumber ? 'missing_issue_number' : 'issue_reader_unavailable',
          runsCreated: 0,
        },
      });
      return {
        accepted: false,
        synced: false,
        error: !issueNumber ? 'missing_issue_number' : 'issue_reader_unavailable',
        issueIntakeAdmission: admission,
        runsCreated: 0,
        statusCode: 412,
      };
    }

    try {
      const issue = await adapter.readIssue(repo, issueNumber);
      if (issue.number !== issueNumber) {
        throw new Error('Forge issue identity mismatch');
      }
      const comments = adapter.listIssueComments
        ? await adapter.listIssueComments(repo, issueNumber)
        : [];
      const snapshot = buildUntrustedIssueSnapshot({ issue, comments });
      const profile = selectIssueProfile({ labels: issue.labels });
      const action = admission.action as IssueIntakeAction;
      const reservedChangeKey = action === 'author_spec'
        ? reserveIssueChangeKey(issueNumber, issue.title)
        : undefined;
      const saved = await saveIssueIntake({
        orgId: project.orgId,
        projectId: project.id,
        issueNumber,
        title: issue.title,
        issueUrl: issue.url,
        profile,
        phase:
          action === 'author_spec'
            ? 'spec_authoring'
            : action === 'triage'
              ? 'triage_queued'
              : undefined,
        reservedChangeKey,
        autoImplRequested: action === 'request_auto_impl' ? true : undefined,
        triageCommentId: event.commentId ?? existingIntake?.triageCommentId ?? null,
        latestIssueSnapshotSha: snapshot.snapshotSha,
        metadata: {
          sourceIssueId: issue.id ?? issueNumber,
          labels: issue.labels,
          snapshot: {
            hiddenCommentsStripped: snapshot.hiddenCommentsStripped,
            secretsRedacted: snapshot.secretsRedacted,
            truncated: snapshot.truncated,
            byteLength: snapshot.byteLength,
          },
        },
      });
      appendIssueIntakeAudit({
        orgId: project.orgId,
        eventKey: `issue-upsert:${input.deliveryEventKey}`,
        eventType: 'issue_intake_webhook_upserted',
        actorSubject: admission.actorAccess?.login ?? event.actor?.login ?? 'forge-webhook',
        payload: {
          projectId: project.id,
          issueNumber,
          intakeId: saved.intake.id,
          action,
          phase: saved.intake.phase,
          reservedChangeKey: saved.intake.reservedChangeKey,
          autoImplRequested: saved.intake.autoImplRequested,
          latestIssueSnapshotSha: saved.intake.latestIssueSnapshotSha,
          runsCreated: 0,
        },
      });
      return {
        accepted: true,
        synced: false,
        issueIntakeAdmission: admission,
        intakeId: saved.intake.id,
        intakePhase: saved.intake.phase,
        runsCreated: 0,
      };
    } catch (err) {
      const statusCode = (err as { statusCode?: number }).statusCode ?? 422;
      appendIssueIntakeAudit({
        orgId: project.orgId,
        eventKey: `issue-upsert-failed:${input.deliveryEventKey}`,
        eventType: 'issue_intake_webhook_failed',
        actorSubject: event.actor?.login ?? 'forge-webhook',
        payload: {
          projectId: project.id,
          issueNumber,
          error: err instanceof Error ? err.message : String(err),
          runsCreated: 0,
        },
      });
      return {
        accepted: false,
        synced: false,
        error: 'issue_intake_webhook_failed',
        message: err instanceof Error ? err.message : String(err),
        issueIntakeAdmission: admission,
        runsCreated: 0,
        statusCode,
      };
    }
  }

  async function processSpecRevisionWebhook(input: {
    event: ForgeEvent;
    project: ProjectRecord;
    adapter: GitForgeAdapter;
    deliveryEventKey: string;
  }): Promise<Record<string, unknown>> {
    const { event, project, adapter } = input;
    const repo = {
      forgeKind: event.forgeKind,
      instance: event.instance,
      id: event.repoId,
    };
    const projectIntakes = await issueIntakeRepository.listProjectIntakes(
      project.orgId,
      project.id,
    );
    const runs = await orchestrator.listRuns(project.orgId);
    const matchingIntakes = new Set<IssueIntakeRow>();

    for (const intake of projectIntakes) {
      const metadata = asRecord(intake.metadata) ?? {};
      const specPrMetadata = asRecord(metadata.specPr) ?? {};
      const reviewIds = [
        metadata.authoringReviewId,
        metadata.specPrReviewId,
        metadata.currentReviewId,
        specPrMetadata.reviewId,
        specPrMetadata.externalId,
      ];
      if (event.reviewId && reviewIds.includes(event.reviewId)) {
        matchingIntakes.add(intake);
      }
      if (event.issueNumber && event.issueNumber === intake.issueNumber) {
        matchingIntakes.add(intake);
      }

      const intakeRuns = runs.filter(
        (run) =>
          run.runKind === 'spec_authoring' &&
          run.issueIntakeId === intake.id,
      );
      for (const run of intakeRuns) {
        for (let generation = run.generation; generation >= 1; generation -= 1) {
          const pullRequest = await publisher.getPullRequestDurable(
            project.orgId,
            run.id,
            generation,
          );
          if (event.reviewId && pullRequest?.externalId === event.reviewId) {
            matchingIntakes.add(intake);
          }
        }
      }
    }

    const intake = [...matchingIntakes][0];
    if (!intake || matchingIntakes.size > 1) {
      appendIssueIntakeAudit({
        orgId: project.orgId,
        eventKey: `spec-revision-target:${input.deliveryEventKey}`,
        eventType: 'spec_pr_revision_target_failed',
        actorSubject: event.actor?.login ?? 'forge-webhook',
        payload: {
          projectId: project.id,
          reviewId: event.reviewId,
          reason: matchingIntakes.size > 1
            ? 'ambiguous_spec_pr_intake'
            : 'spec_pr_intake_not_found',
          runsCreated: 0,
        },
      });
      return {
        accepted: false,
        synced: false,
        error: matchingIntakes.size > 1
          ? 'ambiguous_spec_pr_intake'
          : 'spec_pr_intake_not_found',
        reviewId: event.reviewId ?? null,
        runsCreated: 0,
      };
    }

    const actorAccess = event.actor && adapter.readActorAccess
      ? await adapter.readActorAccess(repo, event.actor).catch(() => undefined)
      : undefined;
    const metadata = asRecord(intake.metadata) ?? {};
    const specPrMetadata = asRecord(metadata.specPr) ?? {};
    const linkedRun = runs.find(
      (run) =>
        run.runKind === 'spec_authoring' &&
        run.issueIntakeId === intake.id &&
        run.generation ===
          (typeof specPrMetadata.generation === 'number'
            ? specPrMetadata.generation
            : typeof metadata.generation === 'number'
              ? metadata.generation
              : run.generation),
    ) ?? runs.find(
      (run) =>
        run.runKind === 'spec_authoring' &&
        run.issueIntakeId === intake.id,
    );
    const generation =
      typeof specPrMetadata.generation === 'number'
        ? specPrMetadata.generation
        : typeof metadata.generation === 'number'
          ? metadata.generation
          : linkedRun?.generation ?? 1;
    const reworkLeft =
      typeof specPrMetadata.reworkLeft === 'number'
        ? specPrMetadata.reworkLeft
        : typeof metadata.reworkLeft === 'number'
          ? metadata.reworkLeft
          : linkedRun?.reworkLeft ?? 2;
    const revision = evaluateRevisionRequest({
      phase: intake.phase,
      reworkLeft,
      maxRework: 2,
      actorAccess,
      commentBody: event.commentBody,
      reviewState: event.reviewState,
    });

    if (!revision.allowed) {
      appendIssueIntakeAudit({
        orgId: project.orgId,
        eventKey: `spec-revision-denied:${input.deliveryEventKey}`,
        eventType: 'spec_pr_revision_denied',
        actorSubject: actorAccess?.login ?? event.actor?.login ?? 'forge-webhook',
        payload: {
          intakeId: intake.id,
          reviewId: event.reviewId,
          reason: revision.reason,
          reworkLeft,
          runsCreated: 0,
        },
      });
      return {
        accepted: false,
        synced: false,
        intakeId: intake.id,
        intakePhase: intake.phase,
        revision,
        runsCreated: 0,
        error: 'spec_pr_revision_denied',
      };
    }

    if (!adapter.readReview || !event.reviewId) {
      appendIssueIntakeAudit({
        orgId: project.orgId,
        eventKey: `spec-revision-state:${input.deliveryEventKey}`,
        eventType: 'spec_pr_supersession_denied',
        actorSubject: actorAccess?.login ?? event.actor?.login ?? 'forge-webhook',
        payload: {
          intakeId: intake.id,
          reviewId: event.reviewId,
          reason: 'review_state_unavailable',
          runsCreated: 0,
        },
      });
      return {
        accepted: false,
        synced: false,
        intakeId: intake.id,
        intakePhase: intake.phase,
        reason: 'review_state_unavailable',
        runsCreated: 0,
        error: 'review_state_unavailable',
      };
    }

    const review = await adapter.readReview(repo, event.reviewId).catch(() => null);
    if (!review) {
      appendIssueIntakeAudit({
        orgId: project.orgId,
        eventKey: `spec-revision-state:${input.deliveryEventKey}`,
        eventType: 'spec_pr_supersession_denied',
        actorSubject: actorAccess?.login ?? event.actor?.login ?? 'forge-webhook',
        payload: {
          intakeId: intake.id,
          reviewId: event.reviewId,
          reason: 'review_state_unavailable',
          runsCreated: 0,
        },
      });
      return {
        accepted: false,
        synced: false,
        intakeId: intake.id,
        intakePhase: intake.phase,
        reason: 'review_state_unavailable',
        runsCreated: 0,
        error: 'review_state_unavailable',
      };
    }
    if (event.headSha && event.headSha !== review.headSha) {
      appendIssueIntakeAudit({
        orgId: project.orgId,
        eventKey: `spec-revision-head:${input.deliveryEventKey}`,
        eventType: 'spec_pr_revision_denied',
        actorSubject: actorAccess?.login ?? event.actor?.login ?? 'forge-webhook',
        payload: {
          intakeId: intake.id,
          reviewId: event.reviewId,
          reason: 'spec_pr_head_sha_mismatch',
          expected: review.headSha,
          actual: event.headSha,
          runsCreated: 0,
        },
      });
      return {
        accepted: false,
        synced: false,
        intakeId: intake.id,
        intakePhase: intake.phase,
        reason: 'spec_pr_head_sha_mismatch',
        runsCreated: 0,
        error: 'spec_pr_head_sha_mismatch',
      };
    }

    const reviewThreads = adapter.listReviewThreads
      ? await adapter.listReviewThreads(repo, event.reviewId).catch(() => null)
      : [];
    if (reviewThreads === null) {
      appendIssueIntakeAudit({
        orgId: project.orgId,
        eventKey: `spec-revision-feedback:${input.deliveryEventKey}`,
        eventType: 'spec_pr_supersession_denied',
        actorSubject: actorAccess?.login ?? event.actor?.login ?? 'forge-webhook',
        payload: {
          intakeId: intake.id,
          reviewId: event.reviewId,
          reason: 'review_threads_unavailable',
          runsCreated: 0,
        },
      });
      return {
        accepted: false,
        synced: false,
        intakeId: intake.id,
        intakePhase: intake.phase,
        reason: 'review_threads_unavailable',
        runsCreated: 0,
        error: 'review_threads_unavailable',
      };
    }

    const plan = planSpecPrSupersession({
      currentReviewState: review.state,
      generation,
      reworkLeft,
      reviewThreads,
    });
    if (!plan.allowed) {
      appendIssueIntakeAudit({
        orgId: project.orgId,
        eventKey: `spec-supersession:${input.deliveryEventKey}`,
        eventType: plan.reason === 'close_merge_race_detected'
          ? 'spec_pr_close_merge_race_detected'
          : 'spec_pr_supersession_denied',
        actorSubject: actorAccess?.login ?? event.actor?.login ?? 'forge-webhook',
        payload: {
          intakeId: intake.id,
          reviewId: event.reviewId,
          generation,
          reason: plan.reason,
          currentReviewState: review.state,
          runsCreated: 0,
        },
      });
      return {
        accepted: false,
        synced: false,
        intakeId: intake.id,
        intakePhase: intake.phase,
        generation,
        reason: plan.reason,
        currentReviewState: review.state,
        runsCreated: 0,
        error: plan.reason,
      };
    }

    let reviewClosed = false;
    if (adapter.closeReview) {
      try {
        await adapter.closeReview({
          repo,
          reviewId: event.reviewId,
          expectedHeadSha: review.headSha,
        });
        reviewClosed = true;
      } catch (err) {
        const currentReview = await adapter.readReview(repo, event.reviewId).catch(() => null);
        const reason = currentReview?.state === 'merged'
          ? 'close_merge_race_detected'
          : 'review_close_failed';
        appendIssueIntakeAudit({
          orgId: project.orgId,
          eventKey: `spec-supersession-close:${input.deliveryEventKey}`,
          eventType: reason === 'close_merge_race_detected'
            ? 'spec_pr_close_merge_race_detected'
            : 'spec_pr_supersession_denied',
          actorSubject: actorAccess?.login ?? event.actor?.login ?? 'forge-webhook',
          payload: {
            intakeId: intake.id,
            reviewId: event.reviewId,
            generation,
            reason,
            error: err instanceof Error ? err.message : String(err),
            runsCreated: 0,
          },
        });
        return {
          accepted: false,
          synced: false,
          intakeId: intake.id,
          intakePhase: intake.phase,
          generation,
          reason,
          currentReviewState: currentReview?.state ?? review.state,
          runsCreated: 0,
          error: reason,
        };
      }
    }

    if (linkedRun && linkedRun.generation === generation) {
      const rebased = await orchestrator
        .rebaseRun(project.orgId, linkedRun.id, linkedRun.baseSha)
        .catch(() => null);
      if (!rebased || !rebased.ok || rebased.run.generation !== plan.nextGeneration) {
        appendIssueIntakeAudit({
          orgId: project.orgId,
          runId: linkedRun.id,
          eventKey: `spec-supersession-generation:${input.deliveryEventKey}`,
          eventType: 'spec_pr_supersession_failed',
          actorSubject: actorAccess?.login ?? event.actor?.login ?? 'forge-webhook',
          payload: {
            intakeId: intake.id,
            reviewId: event.reviewId,
            generation,
            nextGeneration: plan.nextGeneration,
            reason: 'generation_advance_failed',
            runsCreated: 0,
          },
        });
        return {
          accepted: false,
          synced: false,
          intakeId: intake.id,
          intakePhase: intake.phase,
          generation,
          nextGeneration: plan.nextGeneration,
          reason: 'generation_advance_failed',
          runsCreated: 0,
          error: 'generation_advance_failed',
        };
      }
    }
    await publisher.markPullRequestState(
      project.orgId,
      linkedRun?.id ?? intake.id,
      generation,
      'stale',
    );

    const nextMetadata = {
      ...metadata,
      reworkLeft: plan.reworkLeft,
      nextGeneration: plan.nextGeneration,
      feedbackSummary: plan.feedbackSummary,
      reviewThreads: plan.reviewThreads,
      feedbackTruncated: plan.feedbackTruncated,
      priorPullRequestState: 'stale',
      specPr: {
        ...specPrMetadata,
        reviewId: event.reviewId,
        generation,
        nextGeneration: plan.nextGeneration,
        reworkLeft: plan.reworkLeft,
        feedbackSummary: plan.feedbackSummary,
        reviewThreads: plan.reviewThreads,
        feedbackTruncated: plan.feedbackTruncated,
        previousPullRequestState: 'stale',
      },
    };
    const updated = await issueIntakeRepository.updateTriageState({
      orgId: project.orgId,
      intakeId: intake.id,
      metadata: nextMetadata,
    });
    const transitioned = updated
      ? await issueIntakeRepository.transitionPhase({
          orgId: project.orgId,
          intakeId: intake.id,
          expectedPhase: 'spec_pr_open',
          nextPhase: 'superseding',
        })
      : null;
    if (!updated || !transitioned) {
      appendIssueIntakeAudit({
        orgId: project.orgId,
        runId: linkedRun?.id,
        eventKey: `spec-supersession-conflict:${input.deliveryEventKey}`,
        eventType: 'spec_pr_supersession_failed',
        actorSubject: actorAccess?.login ?? event.actor?.login ?? 'forge-webhook',
        payload: {
          intakeId: intake.id,
          reviewId: event.reviewId,
          reason: !updated ? 'intake_update_failed' : 'phase_conflict',
          runsCreated: 0,
        },
      });
      return {
        accepted: false,
        synced: true,
        intakeId: intake.id,
        reason: !updated ? 'intake_update_failed' : 'phase_conflict',
        runsCreated: 0,
        error: 'issue_intake_phase_conflict',
        statusCode: 409,
      };
    }

    appendIssueIntakeAudit({
      orgId: project.orgId,
      runId: linkedRun?.id,
      eventKey: `spec-supersession:${input.deliveryEventKey}`,
      eventType: 'spec_pr_supersession_planned',
      actorSubject: actorAccess?.login ?? event.actor?.login ?? 'forge-webhook',
      payload: {
        intakeId: transitioned.id,
        reviewId: event.reviewId,
        trigger: revision.trigger,
        generation,
        nextGeneration: plan.nextGeneration,
        reworkLeft: plan.reworkLeft,
        feedbackTruncated: plan.feedbackTruncated,
        reviewThreadCount: plan.reviewThreads.length,
        priorPullRequestState: 'stale',
        reviewClosed,
        runsCreated: 0,
      },
    });
    return {
      accepted: true,
      synced: false,
      intakeId: transitioned.id,
      intakePhase: transitioned.phase,
      revision,
      supersession: {
        reason: plan.reason,
        generation,
        nextGeneration: plan.nextGeneration,
        reworkLeft: plan.reworkLeft,
        feedbackSummary: plan.feedbackSummary,
        reviewThreads: plan.reviewThreads,
        feedbackTruncated: plan.feedbackTruncated,
      },
      priorPullRequestState: 'stale',
      reviewClosed,
      runsCreated: 0,
    };
  }

  async function executeSpecMergeHandoff(input: {
    event: ForgeEvent;
    project: ProjectRecord;
    adapter: GitForgeAdapter;
    intake: IssueIntakeRow;
    matchingRunId?: string;
    deliveryEventKey: string;
    rawWebhookPayload?: unknown;
  }): Promise<Record<string, unknown>> {
    const landingSha = GitOidSchema.safeParse(input.event.headSha);
    const expectedTargetRef = `refs/heads/${input.project.defaultBranch}`;
    if (!landingSha.success || input.event.targetRef !== expectedTargetRef) {
      return {
        accepted: false,
        synced: false,
        error: !landingSha.success ? 'missing_landing_sha' : 'non_default_branch',
        intakeId: input.intake.id,
        statusCode: 412,
      };
    }

    try {
      const attestedSpec = await specStore.getLatestSpecRevision(
        input.project.orgId,
        input.project.id,
        input.intake.reservedChangeKey,
      );
      const summary = await specSync.syncProjectSpecs({
        orgId: input.project.orgId,
        projectId: input.project.id,
        sourceShaOverride: landingSha.data,
      });
      const frozenSpec = [...summary.created, ...summary.unchanged].find(
        (spec) =>
          spec.state === 'frozen' &&
          spec.changeKey === input.intake.reservedChangeKey &&
          spec.sourceSha === landingSha.data,
      );
      if (!frozenSpec) {
        appendIssueIntakeAudit({
          orgId: input.project.orgId,
          eventKey: `issue-spec-merge-failed:${input.deliveryEventKey}`,
          eventType: 'issue_spec_merge_failed',
          actorSubject: 'forge-webhook',
          payload: {
            intakeId: input.intake.id,
            reason: 'frozen_spec_change_key_or_sha_mismatch',
            reservedChangeKey: input.intake.reservedChangeKey,
            landingSha: landingSha.data,
          },
        });
        return {
          accepted: false,
          synced: false,
          error: 'frozen_spec_change_key_or_sha_mismatch',
          intakeId: input.intake.id,
          landingSha: landingSha.data,
          statusCode: 412,
        };
      }

      let intake = await issueIntakeRepository.getIntake(input.project.orgId, input.intake.id);
      if (!intake) {
        return {
          accepted: false,
          synced: false,
          error: 'issue_intake_not_found',
          statusCode: 404,
        };
      }
      const updatedProject =
        (await specStore.getProject(input.project.orgId, input.project.id)) ?? input.project;
      const resolvedProof = await resolveSpecLandingProofInput({
        event: input.event,
        intake,
        project: updatedProject,
        adapter: input.adapter,
        attestedSpec,
        landingSpec: frozenSpec,
        rawWebhookPayload: input.rawWebhookPayload,
      });
      const landingProof = verifySpecLandingProof(resolvedProof.proof);
      if (!landingProof.verified) {
        appendIssueIntakeAudit({
          orgId: input.project.orgId,
          runId: input.matchingRunId,
          eventKey: `spec-landing-proof:${input.deliveryEventKey}`,
          eventType: 'spec_landing_proof_failed',
          actorSubject: 'forge-webhook',
          payload: {
            intakeId: intake.id,
            reservedChangeKey: intake.reservedChangeKey,
            landingSha: landingSha.data,
            reason: landingProof.reason,
            violations: landingProof.violations,
            proofSource: resolvedProof.source,
            phase: intake.phase,
            runsCreated: 0,
          },
        });
        return {
          accepted: false,
          synced: false,
          error: 'spec_landing_proof_failed',
          reason: landingProof.reason,
          landingProof: {
            verified: false,
            reason: landingProof.reason,
            violations: landingProof.violations,
            source: resolvedProof.source,
          },
          intakeId: intake.id,
          intakePhase: intake.phase,
          landingSha: landingSha.data,
          statusCode: 412,
        };
      }
      appendIssueIntakeAudit({
        orgId: input.project.orgId,
        runId: input.matchingRunId,
        eventKey: `spec-landing-proof:${input.deliveryEventKey}`,
        eventType: 'spec_landing_proof_verified',
        actorSubject: 'forge-webhook',
        payload: {
          intakeId: intake.id,
          reservedChangeKey: intake.reservedChangeKey,
          landingSha: landingSha.data,
          landingBundleSha: resolvedProof.proof.landingBundleSha,
          attestedBundleSha: resolvedProof.proof.attestedBundleSha,
          landingFileCount: resolvedProof.proof.landingFiles.length,
          attestedFileCount: resolvedProof.proof.attestedFiles.length,
          proofSource: resolvedProof.source,
        },
      });
      if (intake.phase === 'spec_authoring' || intake.phase === 'spec_pr_open') {
        const transitioned = await issueIntakeRepository.transitionPhase({
          orgId: input.project.orgId,
          intakeId: intake.id,
          expectedPhase: intake.phase,
          nextPhase: 'spec_merged',
        });
        if (!transitioned) {
          return {
            accepted: false,
            synced: false,
            error: 'issue_intake_phase_conflict',
            intakeId: intake.id,
            statusCode: 409,
          };
        }
        intake = transitioned;
      } else if (intake.phase !== 'spec_merged' && intake.phase !== 'impl_dispatched') {
        return {
          accepted: false,
          synced: false,
          error: 'invalid_spec_merge_phase',
          intakeId: intake.id,
          phase: intake.phase,
          statusCode: 409,
        };
      }

      const requestKey = `impl:finalization:${intake.id}:${landingSha.data}`;
      appendIssueIntakeAudit({
        orgId: input.project.orgId,
        runId: input.matchingRunId,
        eventKey: `issue-spec-merge:${input.deliveryEventKey}`,
        eventType: 'issue_spec_merged',
        actorSubject: 'forge-webhook',
        payload: {
          intakeId: intake.id,
          specId: frozenSpec.id,
          reservedChangeKey: intake.reservedChangeKey,
          landingSha: landingSha.data,
          phase: intake.phase,
          path: intake.autoImplRequested ? 'auto_impl' : 'default',
        },
      });

      if (!intake.autoImplRequested) {
        return {
          accepted: true,
          synced: true,
          intakeId: intake.id,
          intakePhase: intake.phase,
          landingSha: landingSha.data,
          landingProof: {
            verified: true,
            reason: landingProof.reason,
            source: resolvedProof.source,
          },
          handoff: { path: 'default', specId: frozenSpec.id },
        };
      }

      const template = await orchestrator.findTemplate(input.project.orgId, {
        templateSlug: 'standard-feature',
      });
      if (!template) {
        return {
          accepted: false,
          synced: true,
          error: 'implementation_template_not_found',
          intakeId: intake.id,
          statusCode: 404,
        };
      }
      const implementation = await orchestrator.createRun({
        orgId: input.project.orgId,
        projectId: input.project.id,
        specId: frozenSpec.id,
        runKind: 'implementation',
        specChangeKey: frozenSpec.changeKey,
        specBundleSha: frozenSpec.bundleSha,
        template,
        requestKey,
        targetRef: expectedTargetRef,
        baseSha: landingSha.data,
        initiatedBy: 'forge-webhook',
        specMeta: {
          title: frozenSpec.title,
          targetPaths: frozenSpec.targetPaths,
          verificationCommands: frozenSpec.verificationCommands,
        },
      });
      if (intake.phase === 'spec_merged') {
        const transitioned = await issueIntakeRepository.transitionPhase({
          orgId: input.project.orgId,
          intakeId: intake.id,
          expectedPhase: 'spec_merged',
          nextPhase: 'impl_dispatched',
        });
        if (!transitioned) {
          return {
            accepted: false,
            synced: true,
            error: 'issue_intake_phase_conflict',
            intakeId: intake.id,
            requestKey,
            statusCode: 409,
          };
        }
        intake = transitioned;
      }
      appendIssueIntakeAudit({
        orgId: input.project.orgId,
        runId: implementation.run.id,
        eventKey: `issue-impl-dispatch:${input.deliveryEventKey}:${landingSha.data}`,
        eventType: 'issue_implementation_dispatched',
        actorSubject: 'forge-webhook',
        payload: {
          intakeId: intake.id,
          specId: frozenSpec.id,
          requestKey,
          runCreated: implementation.created,
          landingSha: landingSha.data,
        },
      });
      return {
        accepted: true,
        synced: true,
        intakeId: intake.id,
        intakePhase: intake.phase,
        landingSha: landingSha.data,
        landingProof: {
          verified: true,
          reason: landingProof.reason,
          source: resolvedProof.source,
        },
        handoff: {
          path: 'auto_impl',
          specId: frozenSpec.id,
          runId: implementation.run.id,
          runCreated: implementation.created,
          requestKey,
        },
      };
    } catch (err) {
      const statusCode = (err as { statusCode?: number }).statusCode ?? 422;
      appendIssueIntakeAudit({
        orgId: input.project.orgId,
        eventKey: `issue-spec-merge-error:${input.deliveryEventKey}`,
        eventType: 'issue_spec_merge_failed',
        actorSubject: 'forge-webhook',
        payload: {
          intakeId: input.intake.id,
          error: err instanceof Error ? err.message : String(err),
        },
      });
      return {
        accepted: false,
        synced: false,
        error: 'spec_merge_handoff_failed',
        message: err instanceof Error ? err.message : String(err),
        intakeId: input.intake.id,
        statusCode,
      };
    }
  }

  app.post<{ Params: { forgeKind: string } }>(
    '/api/v1/webhooks/:forgeKind',
    async (request, reply) => {
      const parsedKind = ForgeKindSchema.safeParse(request.params.forgeKind);
      if (!parsedKind.success) {
        return reply.code(400).send({ error: 'unsupported_forge_kind' });
      }
      const forgeKind = parsedKind.data;
      const secret =
        webhookSecrets[forgeKind] ??
        process.env[`${forgeKind.toUpperCase()}_WEBHOOK_SECRET`] ??
        '';
      if (!secret) {
        return reply.code(401).send({ error: 'webhook_secret_not_configured' });
      }

      const normalizedHeaders: Record<string, string | undefined> = {};
      for (const [k, v] of Object.entries(request.headers)) {
        normalizedHeaders[k.toLowerCase()] = Array.isArray(v) ? v[0] : v;
      }
      if (
        (forgeKind === 'github' || forgeKind === 'ghe') &&
        !normalizedHeaders['x-github-event']
      ) {
        normalizedHeaders['x-github-event'] = inferGitHubWebhookEventHeader(
          rawBodyOf(request.body),
        );
      }

      try {
        const adapter = forgeRegistry.get(forgeKind);
        const event = await adapter.verifyAndNormalizeWebhook({
          headers: normalizedHeaders,
          rawBody: rawBodyOf(request.body),
          secret,
        });
        metrics.incrementWebhooksReceived();

        const deliveryEventKey = `webhook:${event.forgeKind}:${event.repoId}:${event.deliveryId}`;
        if (!pgPool) {
          if (processedWebhookDeliveries.has(deliveryEventKey)) {
            return {
              accepted: true,
              deduplicated: true,
              synced: false,
              eventType: event.type,
            };
          }
          processedWebhookDeliveries.add(deliveryEventKey);
        }

        const project = await specStore.findProjectByForgeRepo(
          event.forgeKind,
          event.instance,
          event.repoId,
        );
        if (!project) {
          return {
            accepted: true,
            synced: false,
            reason: 'project_not_registered',
            eventType: event.type,
          };
        }

        if (pgPool) {
          const inserted = await withOrgTransaction(pgPool, project.orgId, async (client) => {
            const result = await client.query(
              `INSERT INTO audit_events (
                 org_id, run_id, event_key, event_type, actor_subject, payload
               ) VALUES ($1, NULL, $2, $3, $4, $5)
               ON CONFLICT (org_id, event_key) DO NOTHING
               RETURNING id`,
              [
                project.orgId,
                deliveryEventKey,
                'webhook_delivery_received',
                'forge-webhook',
                JSON.stringify({
                  type: event.type,
                  forgeKind: event.forgeKind,
                  instance: event.instance,
                  repoId: event.repoId,
                  deliveryId: event.deliveryId,
                  reviewId: event.reviewId,
                  headSha: event.headSha,
                  targetRef: event.targetRef,
                }),
              ],
            );
            return (result.rowCount ?? 0) > 0;
          });
          if (!inserted) {
            return {
              accepted: true,
              deduplicated: true,
              synced: false,
              eventType: event.type,
            };
          }
        }

        if (
          event.type === 'issue_opened' ||
          event.type === 'issue_labeled' ||
          event.type === 'issue_comment_created'
        ) {
          const result = await processIssueIntakeWebhook({
            event,
            project,
            adapter,
            deliveryEventKey,
          });
          const { statusCode, ...response } = result;
          return typeof statusCode === 'number'
            ? reply.code(statusCode).send(response)
            : response;
        }

        if (
          event.type === 'review_comment_created' ||
          event.type === 'review_submitted'
        ) {
          const result = await processSpecRevisionWebhook({
            event,
            project,
            adapter,
            deliveryEventKey,
          });
          const { statusCode, ...response } = result;
          return typeof statusCode === 'number'
            ? reply.code(statusCode).send(response)
            : response;
        }

        if (event.type === 'push' && event.targetRef !== `refs/heads/${project.defaultBranch}`) {
          return {
            accepted: true,
            synced: false,
            reason: 'non_default_branch',
            eventType: event.type,
          };
        }

        // 015: Handle review_merged lifecycle -> archive path plan + release next Batch Wave
        if (event.type === 'review_merged') {
          const runs = await orchestrator.listRuns(project.orgId);
          const matching = await findReviewMergedMatch({
            orgId: project.orgId,
            projectId: project.id,
            reviewId: event.reviewId,
            headSha: event.headSha,
            runs,
            getPullRequest: (runId, generation) =>
              publisher.getPullRequestDurable(project.orgId, runId, generation),
          });
          const matchingRun = matching
            ? runs.find((run) => run.id === matching.runId)
            : undefined;

          const projectIntakes = await issueIntakeRepository.listProjectIntakes(
            project.orgId,
            project.id,
          );
          const runLinkedIntakes = matchingRun
            ? projectIntakes.filter((intake) =>
                intake.id === matchingRun.issueIntakeId ||
                (
                  matchingRun.runKind === 'spec_authoring' &&
                  intake.reservedChangeKey === matchingRun.specChangeKey
                ),
              )
            : [];
          const metadataLinkedIntakes = !matchingRun && event.reviewId && event.headSha
            ? projectIntakes.filter((intake) =>
                intake.metadata.authoringReviewId === event.reviewId &&
                intake.metadata.authoringHeadSha === event.headSha,
              )
            : [];
          const candidateIntakes = matchingRun ? runLinkedIntakes : metadataLinkedIntakes;
          if (candidateIntakes.length > 1) {
            return reply.code(409).send({
              accepted: false,
              synced: false,
              eventType: event.type,
              error: 'ambiguous_spec_authoring_intake',
            });
          }
          const specIntake = candidateIntakes[0];
          if (specIntake) {
            if (matchingRun && matchingRun.headSha !== event.headSha) {
              return reply.code(412).send({
                accepted: false,
                synced: false,
                eventType: event.type,
                error: 'spec_merge_head_sha_mismatch',
                intakeId: specIntake.id,
              });
            }
            const handoff = await executeSpecMergeHandoff({
              event,
              project,
              adapter,
              intake: specIntake,
              matchingRunId: matchingRun?.id,
              deliveryEventKey,
              rawWebhookPayload: unwrapBody<Record<string, unknown>>(request.body),
            });
            const { statusCode, ...handoffResponse } = handoff;
            if (handoff.accepted !== true) {
              return typeof statusCode === 'number'
                ? reply.code(statusCode).send({ eventType: event.type, ...handoffResponse })
                : { eventType: event.type, ...handoffResponse };
            }
            if (matching && matchingRun) {
              await publisher.markPullRequestState(
                project.orgId,
                matchingRun.id,
                matching.generation,
                'merged',
              );
              await orchestrator.onRunMergedReleaseNextWave(project.orgId, matchingRun.id);
            }
            await deliveryPlanOrchestrator.handleRunLifecycleEvent({
              orgId: project.orgId,
              runId: matchingRun?.id ?? specIntake.id,
              kind: 'spec_pr_merged',
              specId: handoffResponse.handoff && typeof handoffResponse.handoff === 'object'
                ? (handoffResponse.handoff as { specId?: string }).specId
                : undefined,
              implRunId: handoffResponse.handoff && typeof handoffResponse.handoff === 'object'
                ? (handoffResponse.handoff as { runId?: string }).runId
                : undefined,
              headSha: event.headSha,
              actor: 'forge-webhook',
              issueIntakeId: specIntake.id,
            });
            return {
              eventType: event.type,
              mergedRunId: matchingRun?.id ?? null,
              ...handoffResponse,
            };
          }

          if (!matching || !matchingRun) {
            return { accepted: true, synced: false, eventType: event.type, mergedRunId: null };
          }
          await publisher.markPullRequestState(
            project.orgId,
            matchingRun.id,
            matching.generation,
            'merged',
          );
          const archivePath = buildOpenSpecArchivePath(matchingRun.specChangeKey);
          const releasedRuns = await orchestrator.onRunMergedReleaseNextWave(project.orgId, matchingRun.id);
          await deliveryPlanOrchestrator.handleRunLifecycleEvent({
            orgId: project.orgId,
            runId: matchingRun.id,
            kind: 'pr_merged',
            headSha: event.headSha,
            actor: 'forge-webhook',
          });
          publisher.appendAudit({
            orgId: project.orgId,
            runId: matchingRun.id,
            eventKey: `merged:${deliveryEventKey}`,
            eventType: 'pull_request_merged',
            actorSubject: 'forge-webhook',
            payload: {
              reviewId: event.reviewId,
              generation: matching.generation,
              archivePath,
              releasedRuns,
            },
          });
          return {
            accepted: true,
            synced: false,
            eventType: event.type,
            mergedRunId: matchingRun.id,
            archivePath,
            releasedRuns,
          };
        }

        const touchesOpenSpec =
          event.type === 'push' &&
          (event.changedPaths ?? []).some((p) => p.startsWith('openspec/changes/'));

        if (!touchesOpenSpec) {
          return { accepted: true, synced: false, eventType: event.type };
        }

        const summary = await specSync.syncProjectSpecs({
          orgId: project.orgId,
          projectId: project.id,
          sourceShaOverride: event.headSha,
        });
        return { accepted: true, synced: true, summary };
      } catch (err) {
        return reply.code(401).send({
          error: 'webhook_verification_failed',
          message: err instanceof Error ? err.message : String(err),
        });
      }
    },
  );

  app.post('/api/v1/specs/lint', async (request) => {
    return lintOpenSpec(unwrapBody<OpenSpecInput>(request.body));
  });

  app.post('/api/v1/batches/overlap-check', async (request) => {
    const body = unwrapBody<{ specs?: OpenSpecInput[] }>(request.body);
    const conflicts = detectBatchPathOverlaps(body.specs ?? []);
    const waves = planBatchExecutionWaves(body.specs ?? []);
    return { conflictCount: conflicts.length, conflicts, waves: waves.waves };
  });

  app.post('/api/v1/templates/validate', async (request, reply) => {
    try {
      const compiled = validateAndCompileWorkflow(unwrapBody<unknown>(request.body));
      return {
        valid: true,
        slug: compiled.definition.slug,
        version: compiled.definition.version,
        definitionSha: compiled.definitionSha,
        entryNodeKeys: compiled.entryNodeKeys,
        topologicalOrder: compiled.topologicalOrder,
      };
    } catch (err) {
      return reply.code(400).send({
        valid: false,
        error: err instanceof Error ? err.message : 'Invalid workflow definition',
      });
    }
  });

  // Serve built Fleet Console static bundle with SPA fallback when available
  const here = path.dirname(fileURLToPath(import.meta.url));
  const webDist = options.webDistDir ?? path.resolve(here, '../../../apps/web/dist');
  const indexHtml = path.join(webDist, 'index.html');
  if (fs.existsSync(indexHtml)) {
    const serveIndex = async (_req: unknown, reply: { type: (t: string) => { send: (body: string) => unknown } }) => {
      return reply.type('text/html').send(fs.readFileSync(indexHtml, 'utf8'));
    };
    app.get('/', serveIndex);
    for (const spaRoute of [
      '/fleet',
      '/reviews',
      '/specs',
      '/issues',
      '/inbox',
      '/products',
      '/products/*',
      '/prototype',
      '/plans',
      '/plans/*',
      '/runs',
      '/runs/*',
      '/settings',
      '/settings/*',
      '/templates',
      '/capacity',
      '/login',
      '/setup',
    ]) {
      app.get(spaRoute, serveIndex);
    }
    app.get('/assets/*', async (request, reply) => {
      const rel = request.url.split('?')[0]!.replace(/^\/+/, '');
      const full = path.resolve(webDist, rel);
      if (!full.startsWith(webDist) || !fs.existsSync(full)) {
        return reply.code(404).send({ error: 'asset_not_found' });
      }
      const mime = full.endsWith('.css')
        ? 'text/css'
        : full.endsWith('.js')
          ? 'application/javascript'
          : full.endsWith('.woff2')
            ? 'font/woff2'
            : full.endsWith('.woff')
              ? 'font/woff'
              : full.endsWith('.svg')
                ? 'image/svg+xml'
                : full.endsWith('.png')
                  ? 'image/png'
                  : 'application/octet-stream';
      return reply.type(mime).send(fs.readFileSync(full));
    });
  }

  return app;
}
