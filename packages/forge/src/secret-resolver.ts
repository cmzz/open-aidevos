import fs from 'node:fs';
import path from 'node:path';

export interface SecretResolver {
  resolve(secretRef: string): Promise<string>;
}

/**
 * Resolves repo-scoped Forge credentials from secret references without leaking global tokens:
 * - `env://VAR_NAME` -> reads process.env[VAR_NAME]
 * - `file:///abs/path` -> reads trimmed secret file
 */
export class DefaultSecretResolver implements SecretResolver {
  constructor(private readonly env: NodeJS.ProcessEnv = process.env) {}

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
    throw new Error(`Unsupported secretRef scheme (expected env:// or file://): ${secretRef}`);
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
