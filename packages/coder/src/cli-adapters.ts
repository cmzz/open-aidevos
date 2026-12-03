import type { CoderBackendName, CoderCapabilities } from '@aidevos-open/contracts';
import { stripCrossBackendCredentials } from './index.js';

export type CliWireApi = 'responses' | 'chat';

export interface CliAdapterInput {
  backend: 'claude-code' | 'codex' | 'opencode' | 'internal-cli';
  prompt: string;
  model: string;
  readOnly: boolean;
  baseEnv: Record<string, string | undefined>;
  gatewayUrl?: string;
  wireApi?: CliWireApi;
  containerized?: boolean;
  customCommandTemplate?: string;
}

export interface FreshContextCommandPlan {
  backend: CoderBackendName;
  executable: string;
  args: string[];
  env: Record<string, string>;
  readOnly: boolean;
}

const GATEWAY_MANAGED_API_KEY_SENTINEL = 'aidevos-gateway-managed';

function resolveWireApi(input: CliAdapterInput): CliWireApi {
  if (input.wireApi) return input.wireApi;
  return process.env.CODEX_WIRE_API === 'chat' ? 'chat' : 'responses';
}

function buildOpenCodeConfig(input: CliAdapterInput): string {
  const modelSeparator = input.model.indexOf('/');
  const hasProviderPrefix = modelSeparator > 0 && modelSeparator < input.model.length - 1;
  const providerName = hasProviderPrefix ? input.model.slice(0, modelSeparator) : 'gateway';
  const modelName = hasProviderPrefix ? input.model.slice(modelSeparator + 1) : input.model;

  return JSON.stringify({
    $schema: 'https://opencode.ai/config.json',
    provider: {
      [providerName]: {
        npm: '@ai-sdk/openai-compatible',
        name: 'Aidevos Gateway',
        options: {
          baseURL: input.gatewayUrl,
          apiKey: GATEWAY_MANAGED_API_KEY_SENTINEL,
        },
        models: {
          [modelName]: { name: input.model },
        },
      },
    },
    permission: {
      edit: input.readOnly ? 'deny' : 'allow',
      bash: input.readOnly ? 'deny' : 'allow',
      webfetch: input.readOnly ? 'deny' : 'allow',
    },
  });
}

function resolveOpenCodeModel(input: CliAdapterInput): string {
  if (input.model.includes('/')) return input.model;
  return `gateway/${input.model}`;
}

export function buildFreshContextCliPlan(input: CliAdapterInput): FreshContextCommandPlan {
  const env = stripCrossBackendCredentials(input.backend, input.baseEnv);

  if (input.backend === 'claude-code') {
    const args = [
      '-p',
      input.prompt,
      '--output-format',
      'stream-json',
      '--model',
      input.model,
      '--no-session-persistence',
    ];
    if (input.readOnly) {
      args.push('--permission-mode', 'plan');
    } else if (input.containerized) {
      args.push('--dangerously-skip-permissions');
    }
    return { backend: 'claude-code', executable: 'claude', args, env, readOnly: input.readOnly };
  }

  if (input.backend === 'codex') {
    const args: string[] = ['exec', '--ephemeral', '--skip-git-repo-check'];
    if (input.containerized) {
      // Safe ONLY inside externally hardened Docker/Kata container (CapDrop=ALL, uid=10001, gateway-only)
      args.push('--dangerously-bypass-approvals-and-sandbox');
    } else {
      args.push('-s', input.readOnly ? 'read-only' : 'workspace-write');
    }
    if (input.gatewayUrl) {
      args.push(
        '-c',
        'model_provider="gateway"',
        '-c',
        'model_providers.gateway.name="aidevos-gateway"',
        '-c',
        `model_providers.gateway.base_url="${input.gatewayUrl}"`,
        '-c',
        `model_providers.gateway.wire_api="${resolveWireApi(input)}"`,
        '-c',
        'model_providers.gateway.env_key="OPENAI_API_KEY"',
      );
    }
    args.push('-m', input.model, input.prompt);
    return { backend: 'codex', executable: 'codex', args, env, readOnly: input.readOnly };
  }

  if (input.backend === 'internal-cli') {
    const template = input.customCommandTemplate?.trim() || 'opencode run --model {model} {prompt}';
    const rendered = template
      .replace(/\{model\}/g, '"$AIDEVOS_MODEL"')
      .replace(/\{gatewayUrl\}/g, '"$AIDEVOS_GATEWAY_URL"');
    env.AIDEVOS_MISSION_PROMPT = input.prompt;
    env.AIDEVOS_MODEL = input.model;
    env.AIDEVOS_GATEWAY_URL = input.gatewayUrl ?? '';
    env.AIDEVOS_READ_ONLY = input.readOnly ? '1' : '0';
    const cmdStr = rendered.includes('{prompt}')
      ? rendered.replace(/\{prompt\}/g, '"$AIDEVOS_MISSION_PROMPT"')
      : `${rendered} "$AIDEVOS_MISSION_PROMPT"`;
    return {
      backend: 'internal-cli',
      executable: 'sh',
      args: ['-c', cmdStr],
      env,
      readOnly: input.readOnly,
    };
  }

  if (input.gatewayUrl || input.readOnly) {
    env.OPENCODE_CONFIG_CONTENT = buildOpenCodeConfig(input);
  }
  env.OPENCODE_DISABLE_AUTOUPDATE = '1';
  const args = ['run', '--model', resolveOpenCodeModel(input)];
  args.push(input.prompt);
  return { backend: 'opencode', executable: 'opencode', args, env, readOnly: input.readOnly };
}

export function getCliBackendCapabilities(
  backend: CliAdapterInput['backend'],
): CoderCapabilities {
  return {
    backend,
    supportsReadOnly: true,
    supportsStructuredStream: true,
    supportsCustomGateway: true,
  };
}
