import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import {
  ForgeKindSchema,
  type AttestationPayload,
  type Attestor,
  type ForgeKind,
  type GitForgeAdapter,
  type WorkflowDefinition,
} from '@aidevos-open/contracts';
import { createDbPool, PgOrchestrationRepository } from '@aidevos-open/db';
import { HmacKeyringAttestor } from '@aidevos-open/evidence';
import {
  detectBatchPathOverlaps,
  lintOpenSpec,
  validateAndCompileWorkflow,
  type OpenSpecInput,
} from '@aidevos-open/openspec';
import { DagSchedulerEngine, planBatchExecutionWaves } from '@aidevos-open/orchestration';
import {
  GitForgeRegistry,
  GiteaForgeAdapter,
  GitHubForgeAdapter,
  GitLabForgeAdapter,
} from '@aidevos-open/forge';
import {
  hasRequiredRole,
  verifyOidcBearerToken,
  type OidcVerifierConfig,
  type VerifiedIdentity,
} from './auth/oidc.js';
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
  pool?: Pool;
  specStore?: SpecStore;
  scheduler?: DagSchedulerEngine;
  attestor?: Attestor;
  forgeAdapters?: GitForgeAdapter[];
  objectStoreRoot?: string;
  webhookSecrets?: Partial<Record<ForgeKind, string>>;
  webDistDir?: string;
}

const DEFAULT_ORG_ID = '00000000-0000-0000-0000-000000000001';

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
];

export function buildControlPlaneApp(options: ControlPlaneOptions = {}): FastifyInstance {
  const authMode = options.authMode ?? (process.env.AUTH_MODE === 'oidc' ? 'oidc' : 'dev');
  const objectStoreRoot =
    options.objectStoreRoot ?? path.resolve(process.env.OBJECT_STORE_ROOT ?? './.local-objects');
  const pgPool =
    options.pool ??
    (process.env.DATABASE_URL && process.env.VITEST !== 'true'
      ? createDbPool(process.env.DATABASE_URL)
      : undefined);
  const pgRepo = pgPool ? new PgOrchestrationRepository(pgPool) : null;
  const specStore = options.specStore ?? (pgPool ? new PgSpecStore(pgPool) : new InMemorySpecStore());
  const specSync = new SpecSyncService(specStore, objectStoreRoot);
  const scheduler = options.scheduler ?? new DagSchedulerEngine();
  const keyId = process.env.ATTESTATION_KEY_ID ?? 'local-dev-v1';
  const hmacSecret = process.env.ATTESTATION_HMAC_SECRET ?? 'dev-only-hmac-key-replace-in-prod';
  const attestor = options.attestor ?? new HmacKeyringAttestor(keyId, { [keyId]: hmacSecret });
  const publisher = new TrustedEvidenceAndPublisher(attestor);
  const webhookSecrets = options.webhookSecrets ?? {};

  for (const wf of BUILTIN_WORKFLOWS) {
    scheduler.registerTemplate(DEFAULT_ORG_ID, wf);
  }

  const app = Fastify({ logger: false });
  const verifiedIdentities = new WeakMap<object, VerifiedIdentity>();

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

  const forgeRegistry = new GitForgeRegistry()
    .register(new GitHubForgeAdapter('github', async () => process.env.GITHUB_TOKEN ?? ''))
    .register(new GitHubForgeAdapter('ghe', async () => process.env.GHE_TOKEN ?? ''))
    .register(new GitLabForgeAdapter(async () => process.env.GITLAB_TOKEN ?? ''))
    .register(new GiteaForgeAdapter(async () => process.env.GITEA_TOKEN ?? ''));
  for (const custom of options.forgeAdapters ?? []) {
    forgeRegistry.register(custom);
  }

  app.addHook('onRequest', async (request, reply) => {
    const url = request.url;
    if (
      url === '/healthz' ||
      url.startsWith('/api/v1/webhooks/') ||
      url.startsWith('/api/v1/worker/') ||
      !url.startsWith('/api/')
    ) {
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
        const identity = verifyOidcBearerToken(auth.slice(7).trim(), options.oidcConfig);
        verifiedIdentities.set(request, identity);
        if (request.method !== 'GET' && !hasRequiredRole(identity, 'operator')) {
          return reply.code(403).send({ error: 'forbidden', message: 'Insufficient RBAC role.' });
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

  app.get('/healthz', async () => ({
    status: 'ok',
    service: 'aidevos-open-control-plane',
    authMode,
    persistence: pgPool ? 'postgres' : 'memory',
    forges: forgeRegistry.listKinds(),
  }));

  app.get('/api/v1/forges', async () => ({
    supported: forgeRegistry.listKinds(),
  }));

  app.get('/api/v1/templates', async (request) => {
    const orgId = resolveOrgId(request);
    return { templates: scheduler.listTemplates(orgId) };
  });

  app.post('/api/v1/templates', async (request, reply) => {
    const orgId = resolveOrgId(request);
    try {
      const created = scheduler.registerTemplate(orgId, unwrapBody<unknown>(request.body));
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

    const project: ProjectRecord = {
      orgId,
      id: body.id ?? crypto.randomUUID(),
      forgeKind: parsedKind.data,
      forgeInstance: body.forgeInstance,
      forgeRepoId: body.forgeRepoId,
      defaultBranch: body.defaultBranch ?? 'main',
      forgeSecretRef: body.forgeSecretRef ?? 'env://FORGE_TOKEN',
      localRepoPath: body.localRepoPath,
    };

    await specStore.createProject(project);
    if (pgRepo) {
      await pgRepo.upsertOrgAndDefaultQuota(orgId, `org-${orgId.slice(0, 8)}`).catch(() => undefined);
    }
    return reply.code(201).send(project);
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

  app.post('/api/v1/runs', async (request, reply) => {
    const orgId = resolveOrgId(request);
    const body = unwrapBody<{
      projectId: string;
      specId: string;
      templateSlug?: string;
      templateId?: string;
      requestKey?: string;
      targetRef?: string;
      baseSha?: string;
    }>(request.body);

    const project = await specStore.getProject(orgId, body.projectId);
    if (!project) return reply.code(404).send({ error: 'project_not_found' });

    const allSpecs = await specStore.listSpecRevisions(orgId, project.id, { latestOnly: false });
    const spec = allSpecs.find((s) => s.id === body.specId);
    if (!spec) return reply.code(404).send({ error: 'spec_not_found' });
    if (spec.state !== 'frozen') {
      return reply.code(400).send({ error: 'spec_not_frozen', message: 'Spec failed pre-flight lint and cannot run.' });
    }

    const template = body.templateId
      ? scheduler.listTemplates(orgId).find((t) => t.id === body.templateId)
      : scheduler.getTemplateBySlug(orgId, body.templateSlug ?? 'standard-feature');
    if (!template) return reply.code(404).send({ error: 'template_not_found' });

    try {
      const created = scheduler.createRun({
        orgId,
        projectId: project.id,
        specId: spec.id,
        specChangeKey: spec.changeKey,
        specBundleSha: spec.bundleSha,
        templateId: template.id,
        requestKey: body.requestKey ?? `${spec.changeKey}:rev${spec.revision}:${template.slug}`,
        targetRef: body.targetRef ?? `refs/heads/${project.defaultBranch}`,
        baseSha: body.baseSha ?? spec.sourceSha,
      });
      return reply.code(created.created ? 201 : 200).send(created);
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode ?? 400;
      return reply.code(status).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/v1/batches', async (request, reply) => {
    const orgId = resolveOrgId(request);
    const body = unwrapBody<{
      projectId: string;
      specIds: string[];
      templateSlug?: string;
      baseSha?: string;
    }>(request.body);

    const project = await specStore.getProject(orgId, body.projectId);
    if (!project) return reply.code(404).send({ error: 'project_not_found' });

    const allSpecs = await specStore.listSpecRevisions(orgId, project.id, { latestOnly: false });
    const selectedSpecs = body.specIds
      .map((id) => allSpecs.find((s) => s.id === id))
      .filter((s): s is NonNullable<typeof s> => Boolean(s));

    const template = scheduler.getTemplateBySlug(orgId, body.templateSlug ?? 'standard-feature');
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

    const dispatched = selectedSpecs
      .filter((s) => s.state === 'frozen')
      .map((spec) =>
        scheduler.createRun({
          orgId,
          projectId: project.id,
          specId: spec.id,
          specChangeKey: spec.changeKey,
          specBundleSha: spec.bundleSha,
          templateId: template.id,
          requestKey: `batch:${spec.changeKey}:rev${spec.revision}:${Date.now()}`,
          targetRef: `refs/heads/${project.defaultBranch}`,
          baseSha: body.baseSha ?? spec.sourceSha,
        }).run,
      );

    return reply.code(201).send({
      dispatchedCount: dispatched.length,
      overlapConflicts,
      waves: wavePlan.waves,
      runs: dispatched,
    });
  });

  app.get('/api/v1/runs', async (request) => {
    const orgId = resolveOrgId(request);
    return { runs: scheduler.listRuns(orgId) };
  });

  app.get<{ Params: { id: string } }>('/api/v1/runs/:id', async (request, reply) => {
    const orgId = resolveOrgId(request);
    const detail = scheduler.getRun(orgId, request.params.id);
    if (!detail) return reply.code(404).send({ error: 'run_not_found' });
    return detail;
  });

  app.get<{ Params: { id: string } }>('/api/v1/runs/:id/evidence', async (request, reply) => {
    const orgId = resolveOrgId(request);
    const detail = scheduler.getRun(orgId, request.params.id);
    if (!detail) return reply.code(404).send({ error: 'run_not_found' });
    const view = publisher.buildEvidenceView(orgId, detail.run.id, detail.run.generation);
    return {
      run: detail.run,
      tasks: detail.tasks,
      ...view,
      auditEvents: publisher.listAuditEvents(orgId, detail.run.id),
    };
  });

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
    }>(request.body);

    const detail = scheduler.getRun(orgId, request.params.id);
    if (!detail) return reply.code(404).send({ error: 'run_not_found' });
    if (body.expectedDiffSha && detail.run.diffSha && body.expectedDiffSha !== detail.run.diffSha) {
      return reply.code(412).send({ error: 'diff_sha_mismatch' });
    }

    const res = scheduler.resolveHumanGate({
      orgId,
      runId: detail.run.id,
      approved: true,
      expectedGeneration: body.expectedGeneration,
      expectedHeadSha: body.expectedHeadSha,
      actor,
    });
    if (!res.ok) return reply.code(412).send({ error: res.reason });

    const gateTask = detail.tasks.find((t) => t.kind === 'human_gate');
    const approvalRec = publisher.recordEvidence({
      orgId,
      runId: detail.run.id,
      taskId: gateTask?.id ?? detail.run.id,
      generation: detail.run.generation,
      leaseEpoch: 0,
      kind: 'approval',
      slot: `approval-g${detail.run.generation}`,
      headSha: body.expectedHeadSha,
      diffSha: detail.run.diffSha,
      objectSha: crypto.createHash('sha256').update(`${actor}:${body.expectedHeadSha}`).digest('hex'),
      objectUri: `memory://approval/${detail.run.id}/g${detail.run.generation}`,
      payload: { approvedBy: actor },
    });
    publisher.appendAudit({
      orgId,
      runId: detail.run.id,
      eventType: 'human_gate_approved',
      actorSubject: actor,
      payload: { generation: detail.run.generation, headSha: body.expectedHeadSha, approvalId: approvalRec.id },
    });
    if (pgRepo) {
      await pgRepo
        .appendAuditEvent({
          orgId,
          eventType: 'human_gate_approved',
          actorSubject: actor,
          payload: { runId: detail.run.id, generation: detail.run.generation, headSha: body.expectedHeadSha },
        })
        .catch(() => undefined);
    }

    let pullRequest = null;
    if (body.publishNow) {
      const project = await specStore.getProject(orgId, detail.run.projectId);
      const allSpecs = await specStore.listSpecRevisions(orgId, detail.run.projectId, { latestOnly: false });
      const spec = allSpecs.find((s) => s.id === detail.run.specId);
      const genEvidence = publisher.listEvidence(orgId, detail.run.id, detail.run.generation);
      const candidate = genEvidence.find((e) => e.kind === 'candidate');
      const verifications = genEvidence.filter((e) => e.kind === 'verification');
      const verifyTasks = detail.tasks.filter((t) => t.kind === 'script');

      if (!project || !spec || !candidate || !detail.run.diffSha) {
        return reply.code(412).send({ error: 'missing_candidate_or_project_for_publish' });
      }

      const attestationPayload: AttestationPayload = {
        orgId,
        projectId: project.id,
        runId: detail.run.id,
        generation: detail.run.generation,
        specDigest: spec.bundleSha,
        templateDigest: detail.run.inputSha,
        policyDigest: detail.run.inputSha,
        baseSha: detail.run.baseSha,
        headSha: body.expectedHeadSha,
        diffSha: detail.run.diffSha,
        candidateBundleDigest: candidate.objectSha,
        toolchainDigest: 'aidevos-open-v1',
        gateReports: verifyTasks.map((vt) => {
          const rec = verifications.find((v) => v.taskId === vt.id);
          return {
            nodeKey: vt.nodeKey,
            exitCode: typeof rec?.payload?.exitCode === 'number' ? rec.payload.exitCode : 1,
            reportDigest: rec?.objectSha ?? '0'.repeat(64),
          };
        }),
        approvalEvidenceIds: [approvalRec.id],
      };

      const pubTask = detail.tasks.find((t) => t.kind === 'system');
      const { record: attRec } = await publisher.signAndStoreAttestation({
        taskId: pubTask?.id ?? detail.run.id,
        leaseEpoch: 1,
        payload: attestationPayload,
      });

      const adapter = forgeRegistry.get(project.forgeKind);
      pullRequest = await publisher.publishIdempotently({
        orgId,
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
        expectedHeadSha: body.expectedHeadSha,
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
        actorSubject: actor,
      });

      if (pubTask) {
        const claimedPub = scheduler.claimNextTask({ orgId, workerId: 'control-plane-publisher' });
        if (claimedPub && claimedPub.task.id === pubTask.id) {
          scheduler.completeTask({
            orgId,
            runId: detail.run.id,
            taskId: pubTask.id,
            generation: pubTask.generation,
            leaseEpoch: claimedPub.task.leaseEpoch,
            leaseOwner: 'control-plane-publisher',
            status: 'succeeded',
            headSha: body.expectedHeadSha,
            diffSha: detail.run.diffSha,
          });
        }
      }
    }

    return { ok: true, run: res.run, approvalEvidenceId: approvalRec.id, pullRequest };
  });

  app.post<{ Params: { id: string } }>('/api/v1/runs/:id/reject', async (request, reply) => {
    const orgId = resolveOrgId(request);
    const actor = resolveActor(request);
    const body = unwrapBody<{ expectedGeneration: number; expectedHeadSha: string; reason?: string }>(
      request.body,
    );
    const res = scheduler.resolveHumanGate({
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
    const claimed = scheduler.claimNextTask({
      workerId: body.workerId,
      orgId: body.orgId,
      leaseSeconds: body.leaseSeconds,
    });
    if (!claimed) return { claimed: null };
    const project = await specStore.getProject(claimed.run.orgId, claimed.run.projectId);
    const candidateEvidence = publisher
      .listEvidence(claimed.run.orgId, claimed.run.id, claimed.run.generation)
      .find((e) => e.kind === 'candidate');
    return {
      claimed: {
        ...claimed,
        project,
        candidateBundleUri: candidateEvidence?.objectUri ?? null,
      },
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
    const res = scheduler.heartbeatLease(body);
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

    const res = scheduler.completeTask(body);
    if (!res.ok) return reply.code(409).send(res);

    if (body.status === 'succeeded' && body.headSha && body.diffSha) {
      const detail = scheduler.getRun(body.orgId, body.runId);
      const task = detail?.tasks.find((t) => t.id === body.taskId);
      if (task?.kind === 'agent' && body.unifiedDiff) {
        publisher.recordEvidence({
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
          objectUri: body.bundleUri ?? `memory://candidate/${body.headSha}`,
          payload: { unifiedDiff: body.unifiedDiff },
        });
      } else if (task?.kind === 'script') {
        publisher.recordEvidence({
          orgId: body.orgId,
          runId: body.runId,
          taskId: body.taskId,
          generation: body.generation,
          leaseEpoch: body.leaseEpoch,
          kind: 'verification',
          slot: `verify-${task.nodeKey}`,
          headSha: body.headSha,
          diffSha: body.diffSha,
          objectSha: crypto.createHash('sha256').update(JSON.stringify(body.output ?? {})).digest('hex'),
          objectUri: `memory://verify/${body.runId}/${task.nodeKey}`,
          payload: { exitCode: body.exitCode ?? 0, ...(body.output ?? {}) },
        });
      }
    }

    return res;
  });

  app.post('/api/v1/admin/reap-leases', async () => {
    return scheduler.reapExpiredLeases();
  });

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

      try {
        const adapter = forgeRegistry.get(forgeKind);
        const event = await adapter.verifyAndNormalizeWebhook({
          headers: normalizedHeaders,
          rawBody: rawBodyOf(request.body),
          secret,
        });

        const touchesOpenSpec =
          event.type === 'push' &&
          (event.changedPaths ?? []).some((p) => p.startsWith('openspec/changes/'));

        if (!touchesOpenSpec) {
          return { accepted: true, synced: false, eventType: event.type };
        }

        const project = await specStore.findProjectByForgeRepo(
          event.forgeKind,
          event.instance,
          event.repoId,
        );
        if (!project || !project.localRepoPath) {
          return {
            accepted: true,
            synced: false,
            reason: 'project_not_registered_or_no_local_mirror',
            eventType: event.type,
          };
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
    return { conflictCount: conflicts.length, conflicts };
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
