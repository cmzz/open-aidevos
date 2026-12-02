import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

const read = (path: string): string => {
  const file = resolve(root, path);
  expect(existsSync(file)).toBe(true);
  return readFileSync(file, 'utf8');
};

const expectAllToContain = (content: string, expectedStrings: readonly string[]): void => {
  for (const expected of expectedStrings) {
    expect(content).toContain(expected);
  }
};

describe('documentation guards', () => {
  it('guards SECURITY.md invariants', () => {
    const security = read('SECURITY.md');
    expectAllToContain(security, [
      'Zero-Secret Two-Phase Sandboxes',
      '--network=none',
      'read-only',
      'Fail-closed exact-SHA attestation',
      '(org_id, run_id, generation, head_sha, diff_sha)',
      'FORCE ROW LEVEL SECURITY',
      'uid=10001',
      'CapDrop=ALL',
      'DATABASE_URL',
      'docker.sock',
      'attestation signing keys',
      'Forge write tokens',
      'raw upstream LLM API keys',
      '3 business days',
      '30 calendar days',
    ]);
  });

  it('guards quickstart', () => {
    const quickstart = read('docs/quickstart.md');
    expectAllToContain(quickstart, [
      'compose-demo',
      'POSTGRES_HOST_PORT',
      'GITEA_HOST_PORT',
      'CONTROL_PLANE_HOST_PORT',
      'GitHub or GitLab',
      'codex',
      'claude-code',
      'opencode',
      'internal-cli',
      'OPENAI_UPSTREAM_URL',
      'OPENAI_API_KEY',
      'ANTHROPIC_API_KEY',
      'Backend/Model',
    ]);
  });

  it('guards Phase D launch documentation', () => {
    const requiredStrings = [
      '13-table',
      'FORCE ROW LEVEL SECURITY',
      'issue_intakes',
      'Anti-Slop',
      'aidevos intakes <projectId>',
    ];
    const forbiddenCommercializationTerms = [
      'Stripe',
      'WeChat Pay',
      'Alipay',
      'pricing page',
    ];

    for (const path of ['README.md', 'CHANGELOG.md']) {
      const documentation = read(path);
      expectAllToContain(documentation, requiredStrings);

      for (const forbidden of forbiddenCommercializationTerms) {
        expect(documentation).not.toContain(forbidden);
      }
    }
  });
});
