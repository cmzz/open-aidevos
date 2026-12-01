import Fastify, { type FastifyInstance } from 'fastify';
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

export interface ControlPlaneOptions {
  authMode?: 'oidc' | 'dev';
}

export function buildControlPlaneApp(options: ControlPlaneOptions = {}): FastifyInstance {
  const authMode = options.authMode ?? (process.env.AUTH_MODE === 'oidc' ? 'oidc' : 'dev');
  const app = Fastify({ logger: false });

  const forgeRegistry = new GitForgeRegistry()
    .register(new GitHubForgeAdapter('github', async () => process.env.GITHUB_TOKEN ?? ''))
    .register(new GitHubForgeAdapter('ghe', async () => process.env.GHE_TOKEN ?? ''))
    .register(new GitLabForgeAdapter(async () => process.env.GITLAB_TOKEN ?? ''))
    .register(new GiteaForgeAdapter(async () => process.env.GITEA_TOKEN ?? ''));

  app.addHook('onRequest', async (request, reply) => {
    if (request.url === '/healthz') return;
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

  app.get('/healthz', async () => ({
    status: 'ok',
    service: 'aidevos-open-control-plane',
    authMode,
    forges: forgeRegistry.listKinds(),
  }));

  app.get('/api/v1/forges', async () => ({
    supported: forgeRegistry.listKinds(),
  }));

  app.post<{ Body: OpenSpecInput }>('/api/v1/specs/lint', async (request) => {
    return lintOpenSpec(request.body);
  });

  app.post<{ Body: { specs: OpenSpecInput[] } }>('/api/v1/batches/overlap-check', async (request) => {
    const conflicts = detectBatchPathOverlaps(request.body.specs ?? []);
    return { conflictCount: conflicts.length, conflicts };
  });

  app.post('/api/v1/templates/validate', async (request, reply) => {
    try {
      const compiled = validateAndCompileWorkflow(request.body);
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
