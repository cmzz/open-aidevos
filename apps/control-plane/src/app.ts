import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify, { type FastifyInstance } from 'fastify';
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
  withOrgTransaction,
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
  detectBatchPathOverlaps,
  lintOpenSpec,
  resolveRequiredApprovers,
  validateAndCompileWorkflow,
  type IssueCompileInput,
  type OpenSpecInput,
} from '@aidevos-open/openspec';
import {
  buildUntrustedIssueSnapshot,
  evaluateIssueIntakeAdmission,
  ISSUE_TRIAGE_TO_SPEC_BUG_TEMPLATE,
  ISSUE_TRIAGE_TO_SPEC_FEATURE_TEMPLATE,
  reserveIssueChangeKey,
  selectIssueProfile,
  type IssueIntakeAction,
} from '@aidevos-open/issue-intake';
import {
  buildOpenSpecArchivePath,
  DagSchedulerEngine,
  planBatchExecutionWaves,
} from '@aidevos-open/orchestration';
import {
  hasRequiredRole,
  verifyOidcBearerTokenAsync,
  type OidcVerifierConfig,
  type VerifiedIdentity,
} from './auth/oidc.js';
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
} from './spec-sync-service.js';

export interface ControlPlaneOptions {
  authMode?: 'oidc' | 'dev';
  oidcConfig?: OidcVerifierConfig;
  workerAuthToken?: string;
  enforceSegregationOfDuties?: boolean;
  pool?: Pool;
  specStore?: SpecStore;
  issueIntakeRepository?: IssueIntakeRepository;
  scheduler?: DagSchedulerEngine;
  attestor?: Attestor;
  objectStore?: ObjectStore;
  secretResolver?: SecretResolver;
  forgeAdapters?: GitForgeAdapter[];
  objectStoreRoot?: string;
  webhookSecrets?: Partial<Record<ForgeKind, string>>;
  webDistDir?: string;
  logger?: boolean;
}

const DEFAULT_ORG_ID = '00000000-0000-0000-0000-000000000001';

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

export function buildControlPlaneApp(options: ControlPlaneOptions = {}): FastifyInstance {
  const authMode = options.authMode ?? (process.env.AUTH_MODE === 'oidc' ? 'oidc' : 'dev');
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
  const resolveTokenForProject = async (proj: ProjectRecord): Promise<string> => {
    if (proj.forgeSecretRef) {
      const resolved = await secretResolver.resolve(proj.forgeSecretRef).catch(() => '');
      if (resolved) return resolved;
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

  // Lightweight Prometheus counters (013/014)
  const metrics = {
    runsDispatched: 0,
    prsPublished: 0,
    webhooksReceived: 0,
    workerClaims: 0,
    leaseReaps: 0,
  };

  const app = Fastify({ logger: options.logger ?? false });
  const verifiedIdentities = new WeakMap<object, VerifiedIdentity>();
  const eventBus = new EventEmitter();
  const runLogs = new Map<string, { entries: Record<string, unknown>[]; bytes: number }>();
  eventBus.setMaxListeners(200);

  function emitOrgEvent(orgId: string, type: string, payload: Record<string, unknown>): void {
    eventBus.emit(`org:${orgId}`, { type, payload, timestamp: new Date().toISOString() });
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

  const resolveProjectToken = async (
    forgeKind: ForgeKind,
    repo: { instance: string; id: string },
    fallbackEnvVar: string,
  ): Promise<string> => {
    const proj = await specStore.findProjectByForgeRepo(forgeKind, repo.instance, repo.id).catch(() => null);
    if (proj?.forgeSecretRef) {
      const resolved = await secretResolver.resolve(proj.forgeSecretRef).catch(() => '');
      if (resolved) return resolved;
    }
    return process.env[fallbackEnvVar] ?? '';
  };

  const forgeRegistry = new GitForgeRegistry()
    .register(new GitHubForgeAdapter('github', (repo) => resolveProjectToken('github', repo, 'GITHUB_TOKEN')))
    .register(new GitHubForgeAdapter('ghe', (repo) => resolveProjectToken('ghe', repo, 'GHE_TOKEN')))
    .register(new GitLabForgeAdapter((repo) => resolveProjectToken('gitlab', repo, 'GITLAB_TOKEN')))
    .register(new GiteaForgeAdapter((repo) => resolveProjectToken('gitea', repo, 'GITEA_TOKEN')));
  for (const custom of options.forgeAdapters ?? []) {
    forgeRegistry.register(custom);
  }

  app.addHook('onRequest', async (request, reply) => {
    const url = request.url;
    if (
      url === '/healthz' ||
      url === '/metrics' ||
      url.startsWith('/api/v1/webhooks/') ||
      !url.startsWith('/api/')
    ) {
      return;
    }

    // Worker workload endpoints: fail-closed when AUTH_MODE=oidc or WORKER_AUTH_TOKEN is configured
    if (url.startsWith('/api/v1/worker/')) {
      if (authMode === 'oidc' || workerAuthToken) {
        if (!workerAuthToken) {
          return reply.code(401).send({
            error: 'worker_auth_not_configured',
            message: 'WORKER_AUTH_TOKEN must be configured for worker endpoints in AUTH_MODE=oidc.',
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

    if (authMode === 'oidc') {
      const auth = request.headers.authorization;
      if (!auth || !auth.startsWith('Bearer ')) {
        return reply.code(401).send({
          error: 'unauthorized',
          message: 'OIDC Bearer token required in enterprise mode (no default org fallback).',
        });
      }
      if (!options.oidcConfig) {
        return reply.code(401).send({
          error: 'oidc_verifier_not_configured',
          message: 'OIDC verification key/issuer must be configured when AUTH_MODE=oidc.',
        });
      }
      try {
        const identity = await verifyOidcBearerTokenAsync(auth.slice(7).trim(), options.oidcConfig);
        verifiedIdentities.set(request, identity);
        if (request.method !== 'GET') {
          const isApprovalRoute = /^\/api\/v1\/runs\/[^/]+\/(approve|reject)(?:\?|$)/.test(url);
          const isAdminRoute = url.startsWith('/api/v1/admin/');
          if (isAdminRoute && !hasRequiredRole(identity, 'org_admin')) {
            return reply.code(403).send({ error: 'admin_role_required', message: 'Admin RBAC role required.' });
          }
          if (isApprovalRoute && !hasRequiredRole(identity, 'approver')) {
            return reply.code(403).send({ error: 'approver_role_required', message: 'Approver RBAC role required.' });
          }
          if (!isAdminRoute && !isApprovalRoute && !hasRequiredRole(identity, 'operator')) {
            return reply.code(403).send({ error: 'forbidden', message: 'Insufficient RBAC role.' });
          }
        }
      } catch (err) {
        return reply.code(401).send({
          error: 'invalid_oidc_token',
          message: err instanceof Error ? err.message : 'OIDC token rejected',
        });
      }
    }
  });

  function resolveOrgId(
    request: { headers: Record<string, string | string[] | undefined> },
  ): string {
    if (authMode === 'oidc') {
      const id = verifiedIdentities.get(request);
      if (!id) throw new Error('Missing verified OIDC identity');
      return id.orgId;
    }
    const devOrg = request.headers['x-org-id'];
    return typeof devOrg === 'string' && devOrg.length > 0 ? devOrg : DEFAULT_ORG_ID;
  }

  function resolveActor(
    request: { headers: Record<string, string | string[] | undefined> },
  ): string {
    if (authMode === 'oidc') {
      return verifiedIdentities.get(request)?.subject ?? 'unknown-oidc-actor';
    }
    const actor = request.headers['x-actor-subject'];
    return typeof actor === 'string' && actor.length > 0 ? actor : 'dev-operator@local';
  }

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

  async function enqueueSpecAuthoringRun(input: {
    intake: IssueIntakeRow;
    project: ProjectRecord;
    baseSha: string;
    actor: string;
  }): Promise<{ created: boolean; runId: string }> {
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
    const lines = [
      '# HELP aidevos_runs_dispatched_total Total delivery runs dispatched',
      '# TYPE aidevos_runs_dispatched_total counter',
      `aidevos_runs_dispatched_total ${metrics.runsDispatched}`,
      '# HELP aidevos_prs_published_total Total verified PRs/MRs published',
      '# TYPE aidevos_prs_published_total counter',
      `aidevos_prs_published_total ${metrics.prsPublished}`,
      '# HELP aidevos_webhooks_received_total Total verified Forge webhooks processed',
      '# TYPE aidevos_webhooks_received_total counter',
      `aidevos_webhooks_received_total ${metrics.webhooksReceived}`,
      '# HELP aidevos_worker_claims_total Total worker task claims',
      '# TYPE aidevos_worker_claims_total counter',
      `aidevos_worker_claims_total ${metrics.workerClaims}`,
      '# HELP aidevos_lease_reaps_total Total expired task leases reaped',
      '# TYPE aidevos_lease_reaps_total counter',
      `aidevos_lease_reaps_total ${metrics.leaseReaps}`,
    ];
    return reply.type('text/plain; version=0.0.4').send(`${lines.join('\n')}\n`);
  });

  app.get('/api/v1/auth/me', async (request) => {
    if (authMode === 'oidc') {
      const id = verifiedIdentities.get(request);
      return { authMode, identity: id ?? null };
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

  app.get('/api/v1/forges', async () => ({
    supported: forgeRegistry.listKinds(),
  }));

  app.get('/api/v1/templates', async (request) => {
    const orgId = resolveOrgId(request);
    return { templates: await orchestrator.listTemplates(orgId) };
  });

  app.post('/api/v1/templates', async (request, reply) => {
    const orgId = resolveOrgId(request);
    try {
      const created = await orchestrator.registerTemplate(orgId, unwrapBody<unknown>(request.body));
      return reply.code(201).send(created);
    } catch (err) {
      return reply.code(400).send({
        error: 'invalid_template',
        message: err instanceof Error ? err.message : String(err),
      });
    }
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

    const parsedKind = ForgeKindSchema.safeParse(body.forgeKind);
    if (!parsedKind.success) {
      return reply.code(400).send({ error: 'invalid_forge_kind' });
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
        let specAuthoringRun: { created: boolean; runId: string } | undefined;
        if (body?.enqueueSpecAuthoring) {
          const baseSha = await resolveIssueBaseSha(project, body.baseSha);
          specAuthoringRun = await enqueueSpecAuthoringRun({
            intake: saved.intake,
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
            intakeId: saved.intake.id,
            phase: saved.intake.phase,
            specAuthoringRun,
          },
        });
        return reply.code(saved.created ? 201 : 200).send({
          intake: saved.intake,
          specAuthoringRun,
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
        appendIssueIntakeAudit({
          orgId,
          eventKey: `issue-rest-author-spec:${crypto.randomUUID()}`,
          eventType: 'issue_intake_spec_authoring',
          actorSubject: actor,
          payload: {
            projectId: project.id,
            issueNumber: request.params.issueNumber,
            intakeId: saved.intake.id,
            reservedChangeKey,
            phase: saved.intake.phase,
          },
        });
        return reply.code(saved.created ? 201 : 200).send({ intake: saved.intake });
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
      agentModel?: string;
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

    try {
      const specVerificationCommands =
        template.slug !== 'compose-demo' && spec.verificationCommands?.length
          ? spec.verificationCommands
          : undefined;
      const effectiveBackend =
        body.agentBackend ??
        (template.slug !== 'compose-demo' && process.env.DEFAULT_AGENT_BACKEND
          ? (process.env.DEFAULT_AGENT_BACKEND as CoderBackendName)
          : undefined);
      const effectiveModel =
        body.agentModel?.trim() ||
        (template.slug !== 'compose-demo' ? process.env.DEFAULT_AGENT_MODEL?.trim() : undefined) ||
        undefined;
      const created = await orchestrator.createRun({
        orgId,
        projectId: project.id,
        specId: spec.id,
        specChangeKey: spec.changeKey,
        specBundleSha: spec.bundleSha,
        template,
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
          effectiveBackend || effectiveModel
            ? { backend: effectiveBackend, model: effectiveModel }
            : undefined,
      });
      if (created.created) {
        metrics.runsDispatched += 1;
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
      agentModel?: string;
    }>(request.body);

    const project = await specStore.getProject(orgId, body.projectId);
    if (!project) return reply.code(404).send({ error: 'project_not_found' });

    const allSpecs = await specStore.listSpecRevisions(orgId, project.id, { latestOnly: false });
    const selectedSpecs = body.specIds
      .map((id) => allSpecs.find((s) => s.id === id))
      .filter((s): s is NonNullable<typeof s> => Boolean(s));

    const template = await orchestrator.findTemplate(orgId, { templateSlug: body.templateSlug });
    if (!template) return reply.code(404).send({ error: 'template_not_found' });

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

    for (const spec of selectedSpecs.filter((s) => s.state === 'frozen')) {
      const waveIdx = waveIndexByChange.get(spec.changeKey) ?? 1;
      const specVerificationCommands =
        template.slug !== 'compose-demo' && spec.verificationCommands?.length
          ? spec.verificationCommands
          : undefined;
      const effectiveBackend =
        body.agentBackend ??
        (template.slug !== 'compose-demo' && process.env.DEFAULT_AGENT_BACKEND
          ? (process.env.DEFAULT_AGENT_BACKEND as CoderBackendName)
          : undefined);
      const effectiveModel =
        body.agentModel?.trim() ||
        (template.slug !== 'compose-demo' ? process.env.DEFAULT_AGENT_MODEL?.trim() : undefined) ||
        undefined;
      const created = await orchestrator.createRun({
        orgId,
        projectId: project.id,
        specId: spec.id,
        specChangeKey: spec.changeKey,
        specBundleSha: spec.bundleSha,
        template,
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
          effectiveBackend || effectiveModel
            ? { backend: effectiveBackend, model: effectiveModel }
            : undefined,
      });
      metrics.runsDispatched += 1;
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

  app.get<{ Params: { id: string } }>('/api/v1/runs/:id/evidence', async (request, reply) => {
    const orgId = resolveOrgId(request);
    const detail = await orchestrator.getRun(orgId, request.params.id);
    if (!detail) return reply.code(404).send({ error: 'run_not_found' });
    const view = await publisher.buildEvidenceViewDurable(orgId, detail.run.id, detail.run.generation);
    return {
      run: detail.run,
      tasks: detail.tasks,
      ...view,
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

    metrics.prsPublished += 1;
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
    metrics.workerClaims += 1;
    const project = await specStore.getProject(claimed.run.orgId, claimed.run.projectId);
    const evidence = await publisher.listEvidenceDurable(
      claimed.run.orgId,
      claimed.run.id,
      claimed.run.generation,
    );
    const candidateEvidence = evidence.find((e) => e.kind === 'candidate');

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
    }> = [];
    if (claimed.run.generation > 1) {
      const prevGen = claimed.run.generation - 1;
      const prevEvidence = await publisher.listEvidenceDurable(
        claimed.run.orgId,
        claimed.run.id,
        prevGen,
      );
      previousFailureFeedback = prevEvidence
        .filter((e) => e.kind === 'verification')
        .filter((e) => {
          const exitCode = e.payload?.exitCode;
          const approved = e.payload?.approved;
          return (typeof exitCode === 'number' && exitCode !== 0) || approved === false || Boolean(e.payload?.failureCode);
        })
        .map((e) => ({
          generation: prevGen,
          kind: e.slot.startsWith('review-') ? 'review' : e.kind,
          slot: e.slot,
          failureCode: typeof e.payload?.failureCode === 'string' ? e.payload.failureCode : undefined,
          exitCode: typeof e.payload?.exitCode === 'number' ? e.payload.exitCode : undefined,
          commands: Array.isArray(e.payload?.commands) ? (e.payload.commands as string[]) : undefined,
          logs: typeof e.payload?.logs === 'string' ? e.payload.logs.slice(0, 8000) : undefined,
        }));
    }

    return {
      claimed: {
        ...claimed,
        project,
        candidateBundleUri: candidateEvidence?.objectUri ?? null,
        previousFailureFeedback,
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
    const bytes = Buffer.byteLength(JSON.stringify(entry), 'utf8');
    if (bytes > 64 * 1024) return reply.code(413).send({ error: 'worker_log_too_large' });
    const buffer = runLogs.get(runId) ?? { entries: [], bytes: 0 };
    buffer.entries.push(entry);
    buffer.bytes += bytes;
    while (buffer.entries.length > 200 || buffer.bytes > 64 * 1024) {
      buffer.bytes -= Buffer.byteLength(JSON.stringify(buffer.entries.shift()!), 'utf8');
    }
    runLogs.set(runId, buffer);
    emitOrgEvent(orgId, 'task_log', entry);
    return { ok: true };
  });

  app.get<{ Params: { id: string } }>('/api/v1/runs/:id/logs', async (request, reply) => {
    const orgId = resolveOrgId(request);
    const detail = await orchestrator.getRun(orgId, request.params.id);
    if (!detail) return reply.code(404).send({ error: 'run_not_found' });
    return { runId: detail.run.id, entries: runLogs.get(detail.run.id)?.entries ?? [] };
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

    emitOrgEvent(body.orgId, 'run_updated', {
      runId: body.runId,
      taskId: body.taskId,
      status: body.status,
      action: res.action,
      runState: res.run.state,
      generation: res.run.generation,
    });

    return res;
  });

  app.post('/api/v1/admin/reap-leases', async () => {
    const out = await orchestrator.reapExpiredLeases();
    metrics.leaseReaps += out.reapedTaskIds.length + out.pgReaped;
    return out;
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

  async function executeSpecMergeHandoff(input: {
    event: ForgeEvent;
    project: ProjectRecord;
    intake: IssueIntakeRow;
    matchingRunId?: string;
    deliveryEventKey: string;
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
        metrics.webhooksReceived += 1;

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
              intake: specIntake,
              matchingRunId: matchingRun?.id,
              deliveryEventKey,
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

  // Serve built 4-Screen Fleet Console static bundle when available
  const here = path.dirname(fileURLToPath(import.meta.url));
  const webDist = options.webDistDir ?? path.resolve(here, '../../../apps/web/dist');
  const indexHtml = path.join(webDist, 'index.html');
  if (fs.existsSync(indexHtml)) {
    app.get('/', async (_req, reply) => {
      return reply.type('text/html').send(fs.readFileSync(indexHtml, 'utf8'));
    });
    app.get('/assets/*', async (request, reply) => {
      const rel = request.url.replace(/^\/+/, '');
      const full = path.resolve(webDist, rel);
      if (!full.startsWith(webDist) || !fs.existsSync(full)) {
        return reply.code(404).send({ error: 'asset_not_found' });
      }
      const mime = full.endsWith('.css')
        ? 'text/css'
        : full.endsWith('.js')
          ? 'application/javascript'
          : 'application/octet-stream';
      return reply.type(mime).send(fs.readFileSync(full));
    });
  }

  return app;
}
