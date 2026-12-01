import { describe, expect, it } from 'vitest';
import { stripCrossBackendCredentials } from './index.js';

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
