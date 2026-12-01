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
  backend: 'claude-code' | 'codex' | 'opencode';
  prompt: string;
  model: string;
  readOnly: boolean;
  baseEnv: Record<string, string | undefined>;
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
    }
    return { backend: 'claude-code', executable: 'claude', args, env, readOnly: input.readOnly };
  }

  if (input.backend === 'codex') {
    const args = [
      'exec',
      '--ephemeral',
      '-s',
      input.readOnly ? 'read-only' : 'workspace-write',
      '-m',
      input.model,
      input.prompt,
    ];
    return { backend: 'codex', executable: 'codex', args, env, readOnly: input.readOnly };
  }

  const args = ['run', '--model', input.model];
  if (input.readOnly) args.push('--readonly');
  args.push(input.prompt);
  return { backend: 'opencode', executable: 'opencode', args, env, readOnly: input.readOnly };
}

export function getCliBackendCapabilities(
  backend: 'claude-code' | 'codex' | 'opencode',
): CoderCapabilities {
  return {
    backend,
    supportsReadOnly: true,
    supportsStructuredStream: true,
    supportsCustomGateway: true,
  };
}
