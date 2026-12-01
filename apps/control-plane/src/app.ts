import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify, { type FastifyInstance } from 'fastify';
import { ForgeKindSchema, type Attestor, type ForgeKind, type WorkflowDefinition } from '@aidevos-open/contracts';
import { HmacKeyringAttestor } from '@aidevos-open/evidence';
import {
  detectBatchPathOverlaps,
  lintOpenSpec,
  validateAndCompileWorkflow,
  type OpenSpecInput,
} from '@aidevos-open/openspec';
import { DagSchedulerEngine } from '@aidevos-open/orchestration';
import {
  GitForgeRegistry,
  GiteaForgeAdapter,
  GitHubForgeAdapter,
  GitLabForgeAdapter,
} from '@aidevos-open/forge';
import { TrustedEvidenceAndPublisher } from './publisher-service.js';
import {
  InMemorySpecStore,
  SpecSyncService,
  type ProjectRecord,
  type SpecStore,
} from './spec-sync-service.js';

export interface ControlPlaneOptions {
  authMode?: 'oidc' | 'dev';
  specStore?: SpecStore;
  scheduler?: DagSchedulerEngine;
  attestor?: Attestor;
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
  const specStore = options.specStore ?? new InMemorySpecStore();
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

  app.addHook('onRequest', async (request, reply) => {
    const url = request.url;
    if (
      url === '/healthz' ||
      url.startsWith('/api/v1/webhooks/') ||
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
    }
  });

  function resolveOrgId(headers: Record<string, string | string[] | undefined>): string {
    if (authMode === 'oidc') {
      const verifiedOrg = headers['x-verified-org-id'];
      if (typeof verifiedOrg !== 'string' || verifiedOrg.length === 0) {
        throw new Error('Missing verified org context under OIDC mode');
      }
      return verifiedOrg;
    }
    const devOrg = headers['x-org-id'];
    return typeof devOrg === 'string' && devOrg.length > 0 ? devOrg : DEFAULT_ORG_ID;
  }

  function resolveActor(headers: Record<string, string | string[] | undefined>): string {
    const actor = headers['x-actor-subject'];
    return typeof actor === 'string' && actor.length > 0 ? actor : 'dev-operator@local';
  }

  app.get('/healthz', async () => ({
    status: 'ok',
    service: 'aidevos-open-control-plane',
    authMode,
    forges: forgeRegistry.listKinds(),
  }));

  app.get('/api/v1/forges', async () => ({
    supported: forgeRegistry.listKinds(),
  }));

  app.get('/api/v1/templates', async (request) => {
    const orgId = resolveOrgId(request.headers);
    return { templates: scheduler.listTemplates(orgId) };
  });

  app.post('/api/v1/templates', async (request, reply) => {
    const orgId = resolveOrgId(request.headers);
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
    const orgId = resolveOrgId(request.headers);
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
    return reply.code(201).send(project);
  });

  app.get('/api/v1/projects', async (request) => {
    const orgId = resolveOrgId(request.headers);
    const projects = await specStore.listProjects(orgId);
    return { projects };
  });

  app.post<{ Params: { id: string } }>('/api/v1/projects/:id/sync-specs', async (request, reply) => {
    const orgId = resolveOrgId(request.headers);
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
      const orgId = resolveOrgId(request.headers);
      const latestOnly = request.query.latestOnly !== 'false';
      const specs = await specStore.listSpecRevisions(orgId, request.params.id, { latestOnly });
      return { specs };
    },
  );

  app.post('/api/v1/runs', async (request, reply) => {
    const orgId = resolveOrgId(request.headers);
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
    const orgId = resolveOrgId(request.headers);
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

    const overlapConflicts = detectBatchPathOverlaps(
      selectedSpecs.map((s) => ({
        changeKey: s.changeKey,
        title: s.title,
        proposalMarkdown: '',
        targetPaths: s.targetPaths,
        acceptanceCriteria: ['synced'],
        verificationCommands: ['synced'],
      })),
    );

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
      runs: dispatched,
    });
  });

  app.get('/api/v1/runs', async (request) => {
    const orgId = resolveOrgId(request.headers);
    return { runs: scheduler.listRuns(orgId) };
  });

  app.get<{ Params: { id: string } }>('/api/v1/runs/:id', async (request, reply) => {
    const orgId = resolveOrgId(request.headers);
    const detail = scheduler.getRun(orgId, request.params.id);
    if (!detail) return reply.code(404).send({ error: 'run_not_found' });
    return detail;
  });

  app.get<{ Params: { id: string } }>('/api/v1/runs/:id/evidence', async (request, reply) => {
    const orgId = resolveOrgId(request.headers);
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
    const orgId = resolveOrgId(request.headers);
    const actor = resolveActor(request.headers);
    const body = unwrapBody<{ expectedGeneration: number; expectedHeadSha: string; expectedDiffSha?: string }>(
      request.body,
    );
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

    return { ok: true, run: res.run, approvalEvidenceId: approvalRec.id };
  });

  app.post<{ Params: { id: string } }>('/api/v1/runs/:id/reject', async (request, reply) => {
    const orgId = resolveOrgId(request.headers);
    const actor = resolveActor(request.headers);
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
    return { claimed };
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
