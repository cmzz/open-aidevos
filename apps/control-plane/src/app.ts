import crypto from 'node:crypto';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { ForgeKindSchema, type ForgeKind } from '@aidevos-open/contracts';
import {
  detectBatchPathOverlaps,
  lintOpenSpec,
  validateAndCompileWorkflow,
  type OpenSpecInput,
} from '@aidevos-open/openspec';
import {
  GitForgeRegistry,
  GiteaForgeAdapter,
  GitHubForgeAdapter,
  GitLabForgeAdapter,
} from '@aidevos-open/forge';
import {
  InMemorySpecStore,
  SpecSyncService,
  type ProjectRecord,
  type SpecStore,
} from './spec-sync-service.js';

export interface ControlPlaneOptions {
  authMode?: 'oidc' | 'dev';
  specStore?: SpecStore;
  objectStoreRoot?: string;
  webhookSecrets?: Partial<Record<ForgeKind, string>>;
}

export function buildControlPlaneApp(options: ControlPlaneOptions = {}): FastifyInstance {
  const authMode = options.authMode ?? (process.env.AUTH_MODE === 'oidc' ? 'oidc' : 'dev');
  const objectStoreRoot =
    options.objectStoreRoot ?? path.resolve(process.env.OBJECT_STORE_ROOT ?? './.local-objects');
  const specStore = options.specStore ?? new InMemorySpecStore();
  const specSync = new SpecSyncService(specStore, objectStoreRoot);
  const webhookSecrets = options.webhookSecrets ?? {};

  const app = Fastify({ logger: false });

  // Capture raw request body for fail-closed HMAC webhook signature verification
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
    if (request.url === '/healthz' || request.url.startsWith('/api/v1/webhooks/')) return;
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
    return typeof devOrg === 'string' && devOrg.length > 0
      ? devOrg
      : '00000000-0000-0000-0000-000000000001';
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

  return app;
}
