import type { CoderBackendName, CoderCapabilities } from '@aidevos-open/contracts';
import { stripCrossBackendCredentials } from './index.js';

export interface FreshContextCommandPlan {
  backend: CoderBackendName;
  executable: string;
  args: string[];
  env: Record<string, string>;
  readOnly: boolean;
}

export function buildFreshContextCliPlan(input: {
  backend: 'claude-code' | 'codex' | 'opencode' | 'internal-cli';
  prompt: string;
  model: string;
  readOnly: boolean;
  baseEnv: Record<string, string | undefined>;
  gatewayUrl?: string;
  wireApi?: 'responses' | 'chat';
  containerized?: boolean;
  customCommandTemplate?: string;
}): FreshContextCommandPlan {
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
    if (input.containerized && !input.readOnly) {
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
        `model_providers.gateway.wire_api="${input.wireApi ?? 'responses'}"`,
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
      .replace(/\{model\}/g, input.model)
      .replace(/\{gatewayUrl\}/g, input.gatewayUrl ?? '');
    // Pass prompt via env var AIDEVOS_MISSION_PROMPT to avoid shell quoting hazards
    env.AIDEVOS_MISSION_PROMPT = input.prompt;
    env.AIDEVOS_MODEL = input.model;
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

  const args = ['run', '--model', input.model];
  if (input.readOnly) args.push('--readonly');
  args.push(input.prompt);
  return { backend: 'opencode', executable: 'opencode', args, env, readOnly: input.readOnly };
}

export function getCliBackendCapabilities(
  backend: 'claude-code' | 'codex' | 'opencode' | 'internal-cli',
): CoderCapabilities {
  return {
    backend,
    supportsReadOnly: true,
    supportsStructuredStream: true,
    supportsCustomGateway: true,
  };
}
