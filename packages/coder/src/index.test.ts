import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildFreshContextCliPlan } from './cli-adapters.js';
import { parseCrossModelReview } from './cross-model-review.js';
import { stripCrossBackendCredentials } from './index.js';

describe('@aidevos-open/coder fresh-context CLI plans', () => {
  it('bypasses nested sandboxing for containerized read-only Codex runs', () => {
    const plan = buildFreshContextCliPlan({
      backend: 'codex',
      prompt: 'Inspect the repository',
      model: 'test-model',
      readOnly: true,
      baseEnv: {},
      containerized: true,
    });

    expect(plan.args).toContain('--dangerously-bypass-approvals-and-sandbox');
    expect(plan.args).not.toContain('-s');
    expect(plan.readOnly).toBe(true);
  });

  it('bypasses nested sandboxing for containerized writable Codex runs', () => {
    const plan = buildFreshContextCliPlan({
      backend: 'codex',
      prompt: 'Implement the change',
      model: 'test-model',
      readOnly: false,
      baseEnv: {},
      containerized: true,
    });

    expect(plan.args).toContain('--dangerously-bypass-approvals-and-sandbox');
    expect(plan.args).not.toContain('-s');
    expect(plan.readOnly).toBe(false);
  });

  it('uses the read-only sandbox for non-containerized read-only Codex runs', () => {
    const plan = buildFreshContextCliPlan({
      backend: 'codex',
      prompt: 'Inspect the repository',
      model: 'test-model',
      readOnly: true,
      baseEnv: {},
      containerized: false,
    });

    expect(plan.args).toContain('-s');
    expect(plan.args).toContain('read-only');
    expect(plan.args).not.toContain('--dangerously-bypass-approvals-and-sandbox');
    expect(plan.readOnly).toBe(true);
  });

  it('uses the writable sandbox for non-containerized writable Codex runs', () => {
    const plan = buildFreshContextCliPlan({
      backend: 'codex',
      prompt: 'Implement the change',
      model: 'test-model',
      readOnly: false,
      baseEnv: {},
      containerized: false,
    });

    expect(plan.args).toContain('-s');
    expect(plan.args).toContain('workspace-write');
    expect(plan.args).not.toContain('--dangerously-bypass-approvals-and-sandbox');
    expect(plan.readOnly).toBe(false);
  });

  it('uses a per-task Codex wire API before the worker environment fallback', () => {
    const explicitPlan = buildFreshContextCliPlan({
      backend: 'codex',
      prompt: 'Implement the change',
      model: 'gpt-5.6-sol',
      readOnly: false,
      baseEnv: {},
      gatewayUrl: 'https://gateway.internal.example/v1',
      wireApi: 'chat',
    });

    expect(explicitPlan.args.join(' ')).toContain(
      'model_providers.gateway.wire_api="chat"',
    );

    vi.stubEnv('CODEX_WIRE_API', 'chat');
    const chatFallbackPlan = buildFreshContextCliPlan({
      backend: 'codex',
      prompt: 'Implement the change',
      model: 'mimo-v2.6-pro',
      readOnly: false,
      baseEnv: {},
      gatewayUrl: 'https://gateway.internal.example/v1',
    });
    expect(chatFallbackPlan.args.join(' ')).toContain(
      'model_providers.gateway.wire_api="chat"',
    );

    vi.stubEnv('CODEX_WIRE_API', 'responses');
    const responsesFallbackPlan = buildFreshContextCliPlan({
      backend: 'codex',
      prompt: 'Implement the change',
      model: 'gpt-5.6-sol',
      readOnly: false,
      baseEnv: {},
      gatewayUrl: 'https://gateway.internal.example/v1',
    });
    expect(responsesFallbackPlan.args.join(' ')).toContain(
      'model_providers.gateway.wire_api="responses"',
    );
  });

  it('routes OpenCode through a read-only gateway config without the readonly flag', () => {
    const model = 'test-model';
    const gatewayUrl = 'https://gateway.internal.example/v1';
    const prompt = 'Audit the candidate';
    const plan = buildFreshContextCliPlan({
      backend: 'opencode',
      prompt,
      model,
      readOnly: true,
      baseEnv: {},
      gatewayUrl,
    });

    expect(plan.args).toEqual(['run', '--model', `gateway/${model}`, prompt]);
    expect(plan.args).not.toContain('--readonly');
    expect(plan.env.OPENCODE_DISABLE_AUTOUPDATE).toBe('1');

    const config = JSON.parse(plan.env.OPENCODE_CONFIG_CONTENT!) as {
      provider: Record<
        string,
        {
          npm: string;
          options: { baseURL: string; apiKey: string };
          models: Record<string, { name: string }>;
        }
      >;
      permission: Record<string, string>;
    };
    expect(config.provider.gateway).toMatchObject({
      npm: '@ai-sdk/openai-compatible',
      options: {
        baseURL: gatewayUrl,
        apiKey: 'aidevos-gateway-managed',
      },
      models: {
        [model]: { name: model },
      },
    });
    expect(config.permission).toEqual({
      edit: 'deny',
      bash: 'deny',
      webfetch: 'deny',
    });
  });

  it('maps prefixed OpenCode model routes to their gateway-backed provider', () => {
    const plan = buildFreshContextCliPlan({
      backend: 'opencode',
      prompt: 'Implement the change',
      model: 'openai/gpt-5.6-sol',
      readOnly: false,
      baseEnv: {},
      gatewayUrl: 'https://gateway.internal.example/v1',
    });

    expect(plan.args).toContain('openai/gpt-5.6-sol');
    const config = JSON.parse(plan.env.OPENCODE_CONFIG_CONTENT!) as {
      provider: Record<string, { options: { baseURL: string } }>;
    };
    expect(config.provider.openai!.options.baseURL).toBe(
      'https://gateway.internal.example/v1',
    );
    expect(plan.args).not.toContain('--readonly');
  });

  it('passes internal CLI runtime values through environment variables', () => {
    const model = 'model $(touch /tmp/forbidden)';
    const gatewayUrl = 'https://gateway.internal.example/v1/$(touch /tmp/forbidden)';
    const prompt = 'prompt $(touch /tmp/forbidden)';
    const plan = buildFreshContextCliPlan({
      backend: 'internal-cli',
      prompt,
      model,
      readOnly: true,
      baseEnv: {},
      gatewayUrl,
      customCommandTemplate:
        'internal-cli run --model {model} --gateway {gatewayUrl} {prompt}',
    });

    expect(plan.args).toEqual([
      '-c',
      'internal-cli run --model "$AIDEVOS_MODEL" --gateway "$AIDEVOS_GATEWAY_URL" "$AIDEVOS_MISSION_PROMPT"',
    ]);
    expect(plan.env).toMatchObject({
      AIDEVOS_MODEL: model,
      AIDEVOS_GATEWAY_URL: gatewayUrl,
      AIDEVOS_MISSION_PROMPT: prompt,
      AIDEVOS_READ_ONLY: '1',
    });
    expect(plan.args[1]).not.toContain(model);
    expect(plan.args[1]).not.toContain(gatewayUrl);
    expect(plan.args[1]).not.toContain(prompt);
  });
});

describe('@aidevos-open/coder credential isolation', () => {
  it('strips platform secrets and cross-backend API keys', () => {
    const env = {
      ANTHROPIC_API_KEY: 'sk-ant',
      OPENAI_API_KEY: 'sk-openai',
      DATABASE_URL: 'postgres://secret',
      GITHUB_TOKEN: 'ghp_secret',
      ATTESTATION_HMAC_SECRET: 'hmac-secret',
      PATH: '/usr/bin',
    };

    const forClaude = stripCrossBackendCredentials('claude-code', env);
    expect(forClaude.ANTHROPIC_API_KEY).toBe('sk-ant');
    expect(forClaude.OPENAI_API_KEY).toBeUndefined();
    expect(forClaude.DATABASE_URL).toBeUndefined();
    expect(forClaude.GITHUB_TOKEN).toBeUndefined();
    expect(forClaude.ATTESTATION_HMAC_SECRET).toBeUndefined();

    const forCodex = stripCrossBackendCredentials('codex', env);
    expect(forCodex.OPENAI_API_KEY).toBe('sk-openai');
    expect(forCodex.ANTHROPIC_API_KEY).toBeUndefined();
  });
});

describe('@aidevos-open/coder stream-json review parsing', () => {
  it('unwraps Claude Code result envelopes before parsing the review report', () => {
    const expected = {
      verdict: 'approve' as const,
      summary: 'The result envelope contains the final Spec Auditor report.',
      findings: [],
      criteriaVerdicts: [
        {
          criterion: 'The candidate satisfies the declared behavior.',
          status: 'pass' as const,
          evidence: 'src/example.ts:1',
        },
      ],
    };
    const output = [
      JSON.stringify({
        type: 'assistant',
        message: {
          content: [
            { type: 'text', text: 'Inspecting the candidate.' },
            { type: 'tool_use', name: 'Read', input: { file_path: 'src/example.ts' } },
          ],
        },
      }),
      JSON.stringify({
        type: 'result',
        subtype: 'success',
        result: JSON.stringify(expected),
      }),
    ].join('\n');

    expect(parseCrossModelReview(output)).toEqual(expected);
  });

  it('unwraps Claude Code assistant text blocks before parsing the review report', () => {
    const expected = {
      verdict: 'request_changes' as const,
      summary: 'The assistant text block contains a blocking finding.',
      findings: [
        {
          severity: 'blocker' as const,
          file: 'src/example.ts',
          message: 'The declared invariant is not enforced.',
          scopeCreep: false,
        },
      ],
    };
    const output = [
      JSON.stringify({
        type: 'assistant',
        message: {
          content: [
            {
              type: 'text',
              text: ['```json', JSON.stringify(expected), '```'].join('\n'),
            },
          ],
        },
      }),
      JSON.stringify({
        type: 'result',
        subtype: 'success',
        result: 'Spec Auditor completed.',
      }),
    ].join('\n');

    expect(parseCrossModelReview(output)).toEqual(expected);
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
});
