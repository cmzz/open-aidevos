import fs from 'node:fs';
import path from 'node:path';

export interface SecretResolver {
  resolve(secretRef: string): Promise<string>;
}

function canonicalVaultPrefix(value: string): string {
  const normalized = value
    .trim()
    .replace(/^\/+/, '')
    .replace(/\/+$/, '')
    .replace(/\/+/g, '/');
  const segments = normalized.split('/');
  if (
    !normalized ||
    /\s/.test(normalized) ||
    segments.some((segment) => !segment || segment === '.' || segment === '..')
  ) {
    throw new Error(`Invalid VAULT_ALLOWED_PATH_PREFIXES entry: ${value}`);
  }
  return normalized;
}

/**
 * Resolves repo-scoped Forge credentials from secret references without leaking global tokens:
 * - `env://VAR_NAME` -> reads process.env[VAR_NAME]
 * - `file:///abs/path` -> reads trimmed secret file
 * - `vault://mount/path[#field]` -> reads HashiCorp Vault KV v2 data
 */
export class DefaultSecretResolver implements SecretResolver {
  constructor(
    private readonly env: NodeJS.ProcessEnv = process.env,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async resolve(secretRef: string): Promise<string> {
    if (secretRef.startsWith('env://')) {
      const varName = secretRef.slice('env://'.length).trim();
      if (!/^[A-Z0-9_]+$/i.test(varName)) {
        throw new Error(`Invalid env secretRef: ${secretRef}`);
      }
      return this.env[varName] ?? '';
    }
    if (secretRef.startsWith('file://')) {
      const filePath = path.resolve(secretRef.slice('file://'.length));
      if (!fs.existsSync(filePath)) {
        throw new Error(`Secret file not found: ${filePath}`);
      }
      return fs.readFileSync(filePath, 'utf8').trim();
    }
    if (secretRef.startsWith('vault://')) {
      return this.resolveVault(secretRef);
    }
    if (secretRef.startsWith('kms://')) {
      throw new Error(
        `Cannot resolve ${secretRef}: no KMS provider is configured (fail-closed)`,
      );
    }
    throw new Error(
      `Unsupported secretRef scheme (expected env://, file://, vault://, or kms://): ${secretRef}`,
    );
  }

  private async resolveVault(secretRef: string): Promise<string> {
    const match = /^vault:\/\/([^/?#]+)\/([^?#]+)(?:#([^?#]+))?$/.exec(secretRef);
    const mount = match?.[1] ?? '';
    const secretPath = match?.[2] ?? '';
    const field = match?.[3];
    const validPathSegments =
      secretPath.split('/').every((segment) => segment && segment !== '.' && segment !== '..');
    if (
      !match ||
      !mount ||
      !secretPath ||
      /\s/.test(mount) ||
      /\s/.test(secretPath) ||
      (field !== undefined && (!field || /\s/.test(field))) ||
      !validPathSegments
    ) {
      throw new Error(
        `Invalid vault secretRef (expected vault://<mount>/<path>[#<field>]): ${secretRef}`,
      );
    }

    const canonicalPath = `${mount}/${secretPath}`.replace(/\/+/g, '/');
    const allowedPrefixesValue = this.env.VAULT_ALLOWED_PATH_PREFIXES;
    if (allowedPrefixesValue !== undefined) {
      const allowedPrefixes = allowedPrefixesValue
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean)
        .map(canonicalVaultPrefix);
      const pathAllowed = allowedPrefixes.some(
        (prefix) => canonicalPath === prefix || canonicalPath.startsWith(`${prefix}/`),
      );
      if (!pathAllowed) {
        throw new Error(
          `Vault secret path is not allowed by VAULT_ALLOWED_PATH_PREFIXES: ${canonicalPath}`,
        );
      }
    }

    const vaultAddress = this.env.VAULT_ADDR?.trim().replace(/\/+$/, '');
    const vaultToken = this.env.VAULT_TOKEN?.trim();
    if (!vaultAddress || !vaultToken) {
      throw new Error(
        `Cannot resolve ${secretRef}: VAULT_ADDR and VAULT_TOKEN are required (fail-closed)`,
      );
    }

    let parsedAddress: URL;
    try {
      parsedAddress = new URL(vaultAddress);
    } catch {
      throw new Error(`Invalid VAULT_ADDR for ${secretRef} (fail-closed)`);
    }
    if (parsedAddress.protocol !== 'https:' && parsedAddress.protocol !== 'http:') {
      throw new Error(`Invalid VAULT_ADDR for ${secretRef} (fail-closed)`);
    }

    const headers: Record<string, string> = {
      'x-vault-token': vaultToken,
      accept: 'application/json',
    };
    const namespace = this.env.VAULT_NAMESPACE?.trim();
    if (namespace) headers['x-vault-namespace'] = namespace;

    const response = await this.fetchImpl(
      `${vaultAddress}/v1/${mount}/data/${secretPath}`,
      {
        method: 'GET',
        headers,
      },
    );
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`Vault secret resolution failed (${response.status}) for ${secretRef}`);
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new Error(`Vault returned invalid JSON for ${secretRef} (fail-closed)`);
    }
    const values =
      (payload as { data?: { data?: Record<string, unknown> } } | null)?.data?.data;
    const resolvedValue = field === undefined ? values?.token ?? values?.value : values?.[field];
    if (typeof resolvedValue !== 'string' || !resolvedValue.trim()) {
      throw new Error(`Vault secret is empty or invalid for ${secretRef} (fail-closed)`);
    }
    return resolvedValue;
  }
}

/**
 * Validates that a tenant-supplied forgeInstance is allowed by the deployment's allowlist
 * (when ALLOWED_FORGE_INSTANCES is configured), preventing SSRF / credential exfiltration.
 */
export function assertAllowedForgeInstance(
  forgeInstance: string,
  allowlistCsv: string | undefined = process.env.ALLOWED_FORGE_INSTANCES,
): void {
  const normalized = forgeInstance
    .trim()
    .replace(/^https?:\/\//, '')
    .replace(/\/+$/, '')
    .toLowerCase();
  if (!normalized || /[\s@]/.test(normalized) || normalized.includes('/')) {
    throw new Error(`Invalid forgeInstance host: ${forgeInstance}`);
  }
  if (!allowlistCsv || !allowlistCsv.trim()) return;
  const allowed = allowlistCsv
    .split(',')
    .map((s) => s.trim().replace(/^https?:\/\//, '').replace(/\/+$/, '').toLowerCase())
    .filter(Boolean);
  if (!allowed.includes(normalized)) {
    throw new Error(
      `Forge instance "${forgeInstance}" is not in ALLOWED_FORGE_INSTANCES (${allowed.join(', ')})`,
    );
  }
}
