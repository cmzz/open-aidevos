import { describe, expect, it } from 'vitest';
import { buildGatewayRuntimeEnv } from './index.js';

describe('@aidevos-open/llm-gateway', () => {
  it('injects corporate CA, proxy, model route, and telemetry disable flags', () => {
    const env = buildGatewayRuntimeEnv(
      {
        endpoint: 'https://llm.corp.internal/v1',
        protocol: 'anthropic-compatible',
        models: { 'coding-primary': 'claude-sonnet-corp' },
        auth: { kind: 'oidc', audience: 'llm-gw', issuer: 'https://sso.corp.internal' },
        caBundleMount: '/etc/ssl/certs/corp-ca.pem',
        proxy: { url: 'http://proxy.corp.internal:8080', noProxy: ['localhost', '.corp.internal'] },
        network: 'air_gapped',
      },
      'coding-primary',
    );
    expect(env.ANTHROPIC_BASE_URL).toBe('https://llm.corp.internal/v1');
    expect(env.ANTHROPIC_MODEL).toBe('claude-sonnet-corp');
    expect(env.NODE_EXTRA_CA_CERTS).toBe('/etc/ssl/certs/corp-ca.pem');
    expect(env.SSL_CERT_FILE).toBe('/etc/ssl/certs/corp-ca.pem');
    expect(env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC).toBe('1');
  });

  it('rejects public model endpoints under air_gapped enterprise policy', () => {
    expect(() =>
      buildGatewayRuntimeEnv(
        {
          endpoint: 'https://api.openai.com/v1',
          protocol: 'openai-compatible',
          models: {},
          auth: { kind: 'api_key', secretRef: 'vault://key' },
          network: 'air_gapped',
        },
        'gpt-5',
      ),
    ).toThrow(/forbids public model endpoint/i);
  });
});
