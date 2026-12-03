import type { AttemptRef, ResourceLimits, ToolchainRef } from '@aidevos-open/contracts';

export const GATEWAY_MANAGED_API_KEY_SENTINEL = 'aidevos-gateway-managed';

const ALLOWED_SANDBOX_ENV_EXACT = new Set([
  'HOME',
  'PATH',
  'LANG',
  'LC_ALL',
  'CI',
  'DO_NOT_TRACK',
  'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_MODEL',
  'OPENAI_BASE_URL',
  'OPENAI_MODEL',
  'AIDEVOS_LLM_MODEL',
  'AIDEVOS_MISSION_PROMPT',
  'AIDEVOS_MODEL',
  'AIDEVOS_READ_ONLY',
  'AIDEVOS_GATEWAY_URL',
  'AIDEVOS_BASE_SHA',
  'AIDEVOS_RESERVED_CHANGE_KEY',
  'NPM_CONFIG_REGISTRY',
  'NO_COLOR',
  'FORCE_COLOR',
  'OPENCODE_CONFIG_CONTENT',
  'OPENCODE_DISABLE_AUTOUPDATE',
  'NODE_EXTRA_CA_CERTS',
  'SSL_CERT_FILE',
  'REQUESTS_CA_BUNDLE',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
]);

const GATEWAY_SENTINEL_ONLY_KEYS = new Set(['OPENAI_API_KEY', 'ANTHROPIC_API_KEY']);

export function filterSandboxEnv(rawEnv: Record<string, string | undefined>): Record<string, string> {
  const safe: Record<string, string> = {};
  for (const [k, v] of Object.entries(rawEnv)) {
    if (v === undefined) continue;
    if (ALLOWED_SANDBOX_ENV_EXACT.has(k)) {
      safe[k] = v;
    } else if (GATEWAY_SENTINEL_ONLY_KEYS.has(k) && v === GATEWAY_MANAGED_API_KEY_SENTINEL) {
      // Allow ONLY the non-secret sentinel so CLIs talk to the internal LLM gateway without holding real keys
      safe[k] = v;
    }
  }
  return safe;
}

export interface HardenedContainerSpec {
  image: string;
  user: '10001:10001';
  networkMode: string;
  capDrop: ['ALL'];
  securityOpt: ['no-new-privileges:true'];
  nanoCpus: number;
  memoryBytes: number;
  pidsLimit: number;
  labels: Record<string, string>;
  env: Record<string, string>;
  command: string[];
}

export function buildHardenedDockerSpec(input: {
  attempt: AttemptRef;
  toolchain: ToolchainRef;
  network: 'none' | 'gateway-only';
  gatewayNetworkName?: string;
  limits: ResourceLimits;
  env: Record<string, string | undefined>;
  command: string[];
  workerId: string;
}): HardenedContainerSpec {
  const networkMode =
    input.network === 'none' ? 'none' : input.gatewayNetworkName ?? 'aidevos_gateway_only';

  if (networkMode === 'host' || networkMode.startsWith('container:')) {
    throw new Error(`Forbidden sandbox networkMode: ${networkMode}`);
  }

  return {
    image: input.toolchain.imageDigest,
    user: '10001:10001',
    networkMode,
    capDrop: ['ALL'],
    securityOpt: ['no-new-privileges:true'],
    nanoCpus: Math.max(100_000_000, input.limits.cpuMillis * 1_000_000),
    memoryBytes: Math.max(128, input.limits.memoryMiB) * 1024 * 1024,
    pidsLimit: Math.max(32, input.limits.pidsLimit),
    labels: {
      'aidevos-open.managed': 'true',
      'aidevos-open.worker_id': input.workerId,
      'aidevos-open.org_id': input.attempt.orgId,
      'aidevos-open.run_id': input.attempt.runId,
      'aidevos-open.task_id': input.attempt.taskId,
      'aidevos-open.generation': String(input.attempt.generation),
      'aidevos-open.lease_epoch': String(input.attempt.leaseEpoch),
    },
    env: filterSandboxEnv(input.env),
    command: input.command,
  };
}

export * from './diff-policy.js';
export * from './docker-provider.js';
export * from './k8s-provider.js';


