import { describe, expect, it } from 'vitest';
import { DefaultSecretResolver } from './secret-resolver.js';

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('DefaultSecretResolver', () => {
  it('preserves env secret resolution backwards compatibility', async () => {
    const resolver = new DefaultSecretResolver({
      FORGE_TOKEN: 'env-secret',
    });

    await expect(resolver.resolve('env://FORGE_TOKEN')).resolves.toBe('env-secret');
  });

  it('resolves Vault KV v2 default token values with optional namespace headers', async () => {
    const vaultToken = 'root-token';
    let requestedUrl = '';
    let requestHeaders = new Headers();
    const fetchImpl: typeof fetch = async (input, init) => {
      requestedUrl = String(input);
      requestHeaders = new Headers(init?.headers);
      return jsonResponse({
        data: {
          data: {
            token: 'vault-token-secret',
            value: 'ignored-value',
          },
          metadata: { version: 4 },
        },
      });
    };
    const resolver = new DefaultSecretResolver(
      {
        VAULT_ADDR: 'https://vault.example/',
        VAULT_TOKEN: vaultToken,
        VAULT_NAMESPACE: 'engineering/platform',
      },
      fetchImpl,
    );

    await expect(
      resolver.resolve('vault://forge/teams/platform'),
    ).resolves.toBe('vault-token-secret');
    expect(requestedUrl).toBe(
      'https://vault.example/v1/forge/data/teams/platform',
    );
    expect(requestHeaders.get('x-vault-token')).toBe(vaultToken);
    expect(requestHeaders.get('x-vault-namespace')).toBe('engineering/platform');
    expect(requestHeaders.get('accept')).toBe('application/json');
  });

  it('resolves explicit Vault fields and falls back to value without a field', async () => {
    const payloads = [
      {
        secretRef: 'vault://secret/app#password',
        payload: {
          data: {
            data: {
              token: 'default-secret',
              password: 'field-secret',
            },
          },
        },
        expected: 'field-secret',
      },
      {
        secretRef: 'vault://secret/app',
        payload: {
          data: {
            data: {
              value: 'value-secret',
            },
          },
        },
        expected: 'value-secret',
      },
    ] as const;

    for (const testCase of payloads) {
      const fetchImpl: typeof fetch = async () => jsonResponse(testCase.payload);
      const resolver = new DefaultSecretResolver(
        {
          VAULT_ADDR: 'https://vault.example',
          VAULT_TOKEN: 'root-token',
        },
        fetchImpl,
      );

      await expect(resolver.resolve(testCase.secretRef)).resolves.toBe(
        testCase.expected,
      );
    }
  });

  it('fails closed when Vault configuration is missing', async () => {
    let requestCount = 0;
    const fetchImpl: typeof fetch = async () => {
      requestCount += 1;
      return jsonResponse({});
    };
    for (const env of [
      {},
      { VAULT_ADDR: 'https://vault.example' },
      {
        VAULT_ADDR: 'https://vault.example',
        VAULT_TOKEN: '   ',
      },
    ]) {
      const resolver = new DefaultSecretResolver(env, fetchImpl);
      await expect(resolver.resolve('vault://secret/app#token')).rejects.toThrow(
        /VAULT_ADDR and VAULT_TOKEN are required/,
      );
    }
    expect(requestCount).toBe(0);
  });

  it('rejects malformed Vault references before making requests', async () => {
    const malformedRefs = [
      'vault://',
      'vault://mount',
      'vault://mount/',
      'vault://mount/path#',
      'vault://mount/path#field#extra',
      'vault://mount//path',
      'vault://mount/../path',
      'vault://mount/path?version=1',
      'vault://mount/path with spaces',
    ];
    let requestCount = 0;
    const fetchImpl: typeof fetch = async () => {
      requestCount += 1;
      return jsonResponse({});
    };
    const resolver = new DefaultSecretResolver(
      {
        VAULT_ADDR: 'https://vault.example',
        VAULT_TOKEN: 'root-token',
      },
      fetchImpl,
    );

    for (const secretRef of malformedRefs) {
      await expect(resolver.resolve(secretRef)).rejects.toThrow(
        /Invalid vault secretRef/,
      );
    }
    expect(requestCount).toBe(0);
  });

  it('fails closed on Vault HTTP errors, invalid JSON, and empty values', async () => {
    for (const status of [400, 403, 404, 500]) {
      const fetchImpl: typeof fetch = async () => jsonResponse({ errors: [] }, status);
      const resolver = new DefaultSecretResolver(
        {
          VAULT_ADDR: 'https://vault.example',
          VAULT_TOKEN: 'root-token',
        },
        fetchImpl,
      );

      await expect(resolver.resolve('vault://secret/app#token')).rejects.toThrow(
        `Vault secret resolution failed (${status})`,
      );
    }

    const invalidJsonResolver = new DefaultSecretResolver(
      {
        VAULT_ADDR: 'https://vault.example',
        VAULT_TOKEN: 'root-token',
      },
      async () => new Response('not-json', { status: 200 }),
    );
    await expect(
      invalidJsonResolver.resolve('vault://secret/app#token'),
    ).rejects.toThrow(/invalid JSON/);

    for (const value of ['', '   ', 42, null]) {
      const emptyResolver = new DefaultSecretResolver(
        {
          VAULT_ADDR: 'https://vault.example',
          VAULT_TOKEN: 'root-token',
        },
        async () => jsonResponse({ data: { data: { token: value } } }),
      );
      await expect(
        emptyResolver.resolve('vault://secret/app#token'),
      ).rejects.toThrow(/empty or invalid/);
    }
  });

  it('returns explicit fail-closed diagnostics for unconfigured KMS references', async () => {
    const resolver = new DefaultSecretResolver({}, async () => {
      throw new Error('fetch must not be called');
    });

    await expect(resolver.resolve('kms://keyring/forge-token')).rejects.toThrow(
      /no KMS provider is configured \(fail-closed\)/,
    );
  });
});
