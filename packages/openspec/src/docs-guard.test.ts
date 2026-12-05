import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

const read = (path: string): string => {
  const file = resolve(root, path);
  expect(existsSync(file)).toBe(true);
  return readFileSync(file, 'utf8');
};

const readJson = (path: string): Record<string, unknown> => {
  return JSON.parse(read(path)) as Record<string, unknown>;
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
      'GET /api/v1/capacity',
      'cross-model-hardening',
      'criteriaVerdicts',
      'pnpm verify:issue-webhook-e2e -- --self-check',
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

  it('guards the signed Gitea issue webhook E2E command', () => {
    const script = read('scripts/verify-issue-to-spec-webhook-e2e.mjs');
    expectAllToContain(script, [
      '--self-check',
      'X-Gitea-Signature',
      'merge_commit_sha',
      'spec_landing_proof_verified',
      'runsCreated',
      'CONTROL_PLANE_HOST_PORT',
      'GITEA_HOST_PORT',
    ]);

    const packageJson = readJson('package.json');
    const scripts = packageJson.scripts as Record<string, unknown>;
    expect(scripts['verify:issue-webhook-e2e']).toBe(
      'node scripts/verify-issue-to-spec-webhook-e2e.mjs',
    );
  });

  it('guards Phase E Strategic Command and Fleet Console documentation', () => {
    const requiredDocumentationStrings = [
      'Anti-Laziness',
      'MISSING_TARGET_PATH',
      'MISSING_TEST_DELTA',
      'Independent Spec Auditor',
      'criteriaVerdicts',
      'GET /api/v1/capacity',
      'Fleet',
      'Review Queue',
      'Specs',
      'Issues',
      'Templates',
      'Capacity & Locks',
      'Draft Spec PR',
      '1 -> N',
      'verify:issue-webhook-e2e',
    ];
    const forbiddenCommercializationTerms = [
      'Stripe',
      'WeChat Pay',
      'Alipay',
      'pricing page',
      'billing',
      'payment gateway',
      'commercial delivery',
      'OPC',
    ];

    for (const path of ['README.md', 'CHANGELOG.md']) {
      const documentation = read(path);
      expectAllToContain(documentation, requiredDocumentationStrings);

      for (const forbidden of forbiddenCommercializationTerms) {
        expect(documentation).not.toContain(forbidden);
      }
    }
  });

  it('guards the v0.2.0 release, Kubernetes smoke command, and zero commercialization posture', () => {
    const packageJson = readJson('package.json');
    const scripts = packageJson.scripts as Record<string, unknown>;
    expect(packageJson.version).toBe('0.2.0');
    expect(scripts['verify:k8s-smoke']).toBe('node scripts/verify-k8s-kind-smoke.mjs');

    for (const path of [
      'deploy/k8s/helm/aidevos-open/values.yaml',
      'deploy/k8s/helm/aidevos-open/values-kind.yaml',
    ]) {
      const values = read(path);
      expect(values.match(/sandboxImage:\s*["']?node:22-alpine["']?/g)).toHaveLength(1);
    }

    const releaseHighlights = [
      'v0.2.0',
      '21-table PostgreSQL 16 schema with `FORCE ROW LEVEL SECURITY`',
      '0004_accounts_and_settings.sql',
      '0005_review_comments.sql',
      'zh-CN',
      'en-US',
      'BrandMark',
      '/settings/*',
      'owner',
      'maintainer',
      'reviewer',
      'viewer',
      'Local Setup Wizard',
      'HttpOnly Sessions',
      'aid_pat_',
      'AUTH_MODE=oidc',
      'POST /api/v1/projects/:id/issue-intakes',
      '/clarify',
      '/specs/:specId/files',
      'review_comments',
      'request-changes',
      'previousFailureFeedback',
      '/routes/<routeId>/v1/*',
      'codex',
      'claude-code',
      'opencode',
      'internal-cli',
      'Unified Helm Chart `0.2.0` & `verify:k8s-smoke`',
      'node:22-alpine',
    ];
    const forbiddenCommercializationTerms = [
      'Stripe',
      'WeChat Pay',
      'Alipay',
      'pricing page',
      'billing',
      'payment gateway',
      'commercial delivery',
      'OPC',
    ];

    for (const path of ['README.md', 'CHANGELOG.md', 'docs/architecture.md']) {
      const documentation = read(path);
      expectAllToContain(documentation, releaseHighlights);

      for (const forbidden of forbiddenCommercializationTerms) {
        expect(documentation).not.toContain(forbidden);
      }
    }
  });

  it('guards v0.3 live-infra and 31-table documentation parity', () => {
    const liveInfra = read('scripts/verify-live-infra.mjs');
    expectAllToContain(liveInfra, [
      'fs.readdirSync(MIGRATIONS_DIR)',
      "file.endsWith('.sql')",
      '.sort()',
      "file.replace(/\\.sql$/, '')",
      'expectedMigrations',
      'applied1.length === expectedMigrations.length',
      'applied2.length === 0',
      'INSERT INTO products',
      'Product RLS leak',
      'NOBYPASSRLS',
    ]);
    expect(liveInfra).not.toContain('applied1.length === 5');

    const migrationFiles = readdirSync(resolve(root, 'packages/db/migrations'))
      .filter((file) => file.endsWith('.sql'))
      .sort()
      .map((file) => file.replace(/\.sql$/, ''));
    expectAllToContain(migrationFiles.join('\n'), [
      '0001_initial',
      '0002_runtime_hardening',
      '0003_issue_intake',
      '0004_accounts_and_settings',
      '0005_review_comments',
      '0006_product_topology',
      '0007_requirement_delivery',
      '0008_delivery_plans',
    ]);

    const requiredDocumentationStrings = [
      '31-table PostgreSQL 16 schema',
      'FORCE ROW LEVEL SECURITY',
      '0006_product_topology.sql',
      '0007_requirement_delivery.sql',
      '0008_delivery_plans.sql',
      'products',
      'product_projects',
      'product_repo_edges',
      'requirements',
      'requirement_snapshots',
      'requirement_confirmations',
      'requirement_defects',
      'requirement_comments',
      'delivery_plans',
      'delivery_plan_items',
    ];
    const forbiddenCommercializationTerms = [
      'Stripe',
      'WeChat Pay',
      'Alipay',
      'pricing page',
      'billing',
      'payment gateway',
      'commercial delivery',
      'OPC',
    ];

    for (const path of ['PROJECT.md', 'docs/architecture.md', 'README.md']) {
      const documentation = read(path);
      expectAllToContain(documentation, requiredDocumentationStrings);

      for (const forbidden of forbiddenCommercializationTerms) {
        expect(documentation).not.toContain(forbidden);
      }
    }
  });
});
