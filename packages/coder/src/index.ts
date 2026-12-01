import type {
  CoderBackendAdapter,
  CoderBackendName,
  CoderCapabilities,
  CoderEvent,
  CoderExit,
} from '@aidevos-open/contracts';

const CLAUDE_CREDENTIAL_KEYS = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN',
];

const CODEX_CREDENTIAL_KEYS = ['OPENAI_API_KEY', 'CODEX_API_KEY'];

const PLATFORM_FORBIDDEN_KEYS = [
  'DATABASE_URL',
  'ATTESTATION_HMAC_SECRET',
  'ATTESTATION_PRIVATE_KEY',
  'WORKER_AUTH_TOKEN',
  'GITHUB_TOKEN',
  'GHE_TOKEN',
  'GITLAB_TOKEN',
  'GITEA_TOKEN',
  'NODE_OPTIONS',
  'LD_PRELOAD',
];

export function stripCrossBackendCredentials(
  targetBackend: CoderBackendName,
  baseEnv: Record<string, string | undefined>,
): Record<string, string> {
  const blocked = new Set<string>(PLATFORM_FORBIDDEN_KEYS);
  if (targetBackend === 'claude-code') {
    for (const k of CODEX_CREDENTIAL_KEYS) blocked.add(k);
  } else if (targetBackend === 'codex') {
    for (const k of CLAUDE_CREDENTIAL_KEYS) blocked.add(k);
  }

  const sanitized: Record<string, string> = {};
  for (const [k, v] of Object.entries(baseEnv)) {
    if (v === undefined || blocked.has(k)) continue;
    sanitized[k] = v;
  }
  return sanitized;
}

export class DemoCoderAdapter implements CoderBackendAdapter {
  readonly name = 'demo' as const;

  capabilities(): CoderCapabilities {
    return {
      backend: 'demo',
      supportsReadOnly: true,
      supportsStructuredStream: true,
      supportsCustomGateway: true,
    };
  }

  invoke(input: {
    spec: { digest: string; uri: string };
    workdir: string;
    modelRoute: string;
    readOnly: boolean;
    env: Record<string, string>;
    deadline: string;
    signal: AbortSignal;
  }): { events: AsyncIterable<CoderEvent>; result: Promise<CoderExit> } {
    async function* stream(): AsyncIterable<CoderEvent> {
      yield {
        seq: 1,
        timestamp: new Date().toISOString(),
        type: 'progress',
        message: `Loaded frozen spec ${input.spec.digest.slice(0, 12)} (route=${input.modelRoute}, readOnly=${input.readOnly})`,
      };
      yield {
        seq: 2,
        timestamp: new Date().toISOString(),
        type: 'usage',
        message: 'Deterministic demo execution completed',
        data: { inputTokens: 120, outputTokens: 48 },
      };
    }

    const result: Promise<CoderExit> = Promise.resolve({
      outcome: input.signal.aborted ? 'cancelled' : 'completed',
      exitCode: input.signal.aborted ? 130 : 0,
      summary: 'Demo backend completed cleanly',
      usage: { inputTokens: 120, outputTokens: 48 },
    });

    return { events: stream(), result };
  }
}

export class CoderBackendRegistry {
  private readonly adapters = new Map<CoderBackendName, CoderBackendAdapter>();

  register(adapter: CoderBackendAdapter): this {
    this.adapters.set(adapter.name, adapter);
    return this;
  }

  get(name: CoderBackendName): CoderBackendAdapter {
    const adapter = this.adapters.get(name);
    if (!adapter) {
      throw new Error(`No CoderBackendAdapter registered for "${name}"`);
    }
    return adapter;
  }
}

export * from './cli-adapters.js';
export * from './cross-model-review.js';

