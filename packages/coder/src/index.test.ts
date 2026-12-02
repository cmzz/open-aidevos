import { describe, expect, it } from 'vitest';
import { buildFreshContextCliPlan } from './cli-adapters.js';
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
