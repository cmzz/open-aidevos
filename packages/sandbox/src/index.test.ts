import { describe, expect, it } from 'vitest';
import {
  buildHardenedDockerSpec,
  filterSandboxEnv,
  GATEWAY_MANAGED_API_KEY_SENTINEL,
} from './index.js';

describe('@aidevos-open/sandbox zero-secret hardening', () => {
  it('enforces non-root, CapDrop ALL, strict env allowlist, and blocks host networking', () => {
    const spec = buildHardenedDockerSpec({
      attempt: { orgId: 'o1', runId: 'r1', taskId: 't1', generation: 1, leaseEpoch: 2 },
      toolchain: { imageDigest: 'node:22-alpine@sha256:abc', language: 'node' },
      network: 'none',
      limits: { cpuMillis: 2000, memoryMiB: 2048, pidsLimit: 256, timeoutSeconds: 300 },
      env: {
        DATABASE_URL: 'postgres://leaked',
        GITHUB_TOKEN: 'ghp_leaked',
        ATTESTATION_HMAC_SECRET: 'hmac_leaked',
        NODE_OPTIONS: '--require /tmp/evil.js',
        CI: 'true',
        NODE_EXTRA_CA_CERTS: '/etc/ssl/certs/corp-ca.pem',
      },
      command: ['pnpm', 'test'],
      workerId: 'worker-1',
    });

    expect(spec.user).toBe('10001:10001');
    expect(spec.networkMode).toBe('none');
    expect(spec.capDrop).toEqual(['ALL']);
    expect(spec.securityOpt).toEqual(['no-new-privileges:true']);
    expect(spec.env).toEqual({
      CI: 'true',
      NODE_EXTRA_CA_CERTS: '/etc/ssl/certs/corp-ca.pem',
    });

    expect(() =>
      buildHardenedDockerSpec({
        attempt: { orgId: 'o1', runId: 'r1', taskId: 't1', generation: 1, leaseEpoch: 2 },
        toolchain: { imageDigest: 'node:22-alpine@sha256:abc', language: 'node' },
        network: 'gateway-only',
        gatewayNetworkName: 'host',
        limits: { cpuMillis: 1000, memoryMiB: 1024, pidsLimit: 128, timeoutSeconds: 300 },
        env: {},
        command: ['echo', 'hi'],
        workerId: 'worker-1',
      }),
    ).toThrow(/Forbidden sandbox networkMode/);

    // Real upstream LLM API keys MUST still be stripped, while non-secret gateway sentinel is allowed
    const envWithRealKeys = filterSandboxEnv({
      OPENAI_API_KEY: 'sk-real-secret-key',
      ANTHROPIC_API_KEY: 'sk-ant-real-secret',
      CI: 'true',
    });
    expect(envWithRealKeys).toEqual({ CI: 'true' });

    const envWithSentinel = filterSandboxEnv({
      OPENAI_API_KEY: GATEWAY_MANAGED_API_KEY_SENTINEL,
      OPENAI_BASE_URL: 'http://demo-gateway:4199/v1',
    });
    expect(envWithSentinel).toEqual({
      OPENAI_API_KEY: GATEWAY_MANAGED_API_KEY_SENTINEL,
      OPENAI_BASE_URL: 'http://demo-gateway:4199/v1',
    });
  });
});
