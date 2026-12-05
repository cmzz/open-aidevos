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

const readComposeService = (compose: string, serviceName: string): string => {
  const escapedServiceName = serviceName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const servicePattern = new RegExp(
    `^  ${escapedServiceName}:\\r?\\n([\\s\\S]*?)(?=^  [A-Za-z0-9_-]+:|^networks:|^volumes:)`,
    'm',
  );
  const match = servicePattern.exec(compose);
  expect(match).not.toBeNull();
  return match?.[1] ?? '';
};

const listTypeScriptSourceFiles = (relativeDirectory: string): string[] => {
  const absoluteDirectory = resolve(root, relativeDirectory);
  const files: string[] = [];
  for (const entry of readdirSync(absoluteDirectory, { withFileTypes: true })) {
    const relativePath = `${relativeDirectory}/${entry.name}`;
    if (entry.isDirectory()) {
      files.push(...listTypeScriptSourceFiles(relativePath));
    } else if (
      entry.isFile() &&
      /\.(ts|tsx)$/.test(entry.name) &&
      !/\.test\.(ts|tsx)$/.test(entry.name)
    ) {
      files.push(relativePath);
    }
  }
  return files;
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

    const productionValues = read('deploy/k8s/helm/aidevos-open/values.yaml');
    expect(
      productionValues.match(
        /sandboxImage:\s*["']?ghcr\.io\/cmzz\/open-aidevos-sandbox-node-codex:0\.3\.1["']?/g,
      ),
    ).toHaveLength(1);

    const kindValues = read('deploy/k8s/helm/aidevos-open/values-kind.yaml');
    expect(kindValues.match(/sandboxImage:\s*["']?node:22-alpine["']?/g)).toHaveLength(1);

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

  it('guards turnkey sandbox images and production deployment defaults', () => {
    const releaseImagesWorkflow = read('.github/workflows/release-images.yml');
    expectAllToContain(releaseImagesWorkflow, [
      'image: open-aidevos-control-plane',
      'image: open-aidevos-worker',
      'image: open-aidevos-sandbox-node',
      'dockerfile: deploy/images/node.Dockerfile',
      'INSTALL_CODEX_CLI=true',
      'INSTALL_CLAUDE_CLI=true',
    ]);

    const ciWorkflow = read('.github/workflows/ci.yml');
    expect(ciWorkflow).toContain('node scripts/verify-github-adapter-live.mjs --self-check');

    const compose = read('docker-compose.yml');
    expect(compose).not.toContain('auto/gpt-');
    expectAllToContain(compose, [
      'AUTH_MODE: ${AUTH_MODE:-dev}',
      'CODEX_MODEL: ${CODEX_MODEL:-gpt-5-codex}',
      'OPENCODE_MODEL: ${OPENCODE_MODEL:-gpt-5-codex}',
      'REVIEWER_AGENT_MODEL: ${REVIEWER_AGENT_MODEL:-claude-sonnet-4-5}',
      'profiles: ["sandbox-build"]',
      'dockerfile: deploy/images/node.Dockerfile',
      'INSTALL_CODEX_CLI: ${INSTALL_CODEX_CLI:-false}',
      'INSTALL_CLAUDE_CLI: ${INSTALL_CLAUDE_CLI:-false}',
      'INSTALL_OPENCODE_CLI: ${INSTALL_OPENCODE_CLI:-false}',
    ]);

    const controlPlaneOnlyVariables = [
      'AUTH_MODE',
      'OIDC_ISSUER',
      'OIDC_AUDIENCE',
      'OIDC_JWKS_URI',
      'OIDC_CLIENT_ID',
      'OIDC_CLIENT_SECRET',
      'OIDC_AUTHORIZATION_ENDPOINT',
      'OIDC_TOKEN_ENDPOINT',
      'OIDC_REDIRECT_URI',
      'OIDC_POST_LOGIN_REDIRECT_URL',
      'VAULT_ADDR',
      'VAULT_TOKEN',
      'VAULT_NAMESPACE',
    ];
    const controlPlaneService = readComposeService(compose, 'control-plane');
    expectAllToContain(
      controlPlaneService,
      [
        'AUTH_MODE: ${AUTH_MODE:-dev}',
        'OIDC_ISSUER: ${OIDC_ISSUER:-}',
        'OIDC_AUDIENCE: ${OIDC_AUDIENCE:-}',
        'OIDC_JWKS_URI: ${OIDC_JWKS_URI:-}',
        'OIDC_CLIENT_ID: ${OIDC_CLIENT_ID:-}',
        'OIDC_CLIENT_SECRET: ${OIDC_CLIENT_SECRET:-}',
        'OIDC_AUTHORIZATION_ENDPOINT: ${OIDC_AUTHORIZATION_ENDPOINT:-}',
        'OIDC_TOKEN_ENDPOINT: ${OIDC_TOKEN_ENDPOINT:-}',
        'OIDC_REDIRECT_URI: ${OIDC_REDIRECT_URI:-}',
        'OIDC_POST_LOGIN_REDIRECT_URL: ${OIDC_POST_LOGIN_REDIRECT_URL:-}',
        'VAULT_ADDR: ${VAULT_ADDR:-}',
        'VAULT_TOKEN: ${VAULT_TOKEN:-}',
        'VAULT_NAMESPACE: ${VAULT_NAMESPACE:-}',
      ],
    );

    for (const serviceName of [
      'postgres',
      'gitea',
      'demo-gateway',
      'bootstrap',
      'worker',
      'sandbox-image',
    ]) {
      const service = readComposeService(compose, serviceName);
      for (const variable of controlPlaneOnlyVariables) {
        expect(service).not.toContain(variable);
      }
    }

    const workerService = readComposeService(compose, 'worker');
    expect(workerService).not.toContain('VAULT_TOKEN');
    expect(workerService).not.toContain('OIDC_CLIENT_SECRET');

    const environmentExample = read('.env.example');
    expectAllToContain(environmentExample, [
      'AUTH_MODE=local|oidc|dev',
      'OIDC_ISSUER=',
      'OIDC_AUDIENCE=',
      'OIDC_JWKS_URI=',
      'OIDC_CLIENT_ID=',
      'OIDC_CLIENT_SECRET=',
      'OIDC_AUTHORIZATION_ENDPOINT=',
      'OIDC_TOKEN_ENDPOINT=',
      'OIDC_REDIRECT_URI=',
      'OIDC_POST_LOGIN_REDIRECT_URL=',
      'Vault KV v2',
      'VAULT_ADDR=',
      'VAULT_TOKEN=',
      'VAULT_NAMESPACE=',
      'INSTALL_CODEX_CLI=false',
      'INSTALL_CLAUDE_CLI=false',
      'INSTALL_OPENCODE_CLI=false',
      'docker compose --profile sandbox-build build sandbox-image',
      'docker pull ghcr.io/cmzz/open-aidevos-sandbox-node:0.3.1',
    ]);

    const chart = read('deploy/k8s/helm/aidevos-open/Chart.yaml');
    expectAllToContain(chart, ['version: 0.3.1', 'appVersion: "0.3.1"']);

    const productionValues = read('deploy/k8s/helm/aidevos-open/values.yaml');
    expectAllToContain(productionValues, [
      'ghcr.io/cmzz/open-aidevos-control-plane:0.3.1',
      'ghcr.io/cmzz/open-aidevos-worker:0.3.1',
      'sandboxImage: "ghcr.io/cmzz/open-aidevos-sandbox-node-codex:0.3.1"',
    ]);

    const kindValues = read('deploy/k8s/helm/aidevos-open/values-kind.yaml');
    expect(kindValues).toContain('sandboxImage: "node:22-alpine"');
    expect(kindValues).not.toContain('open-aidevos-sandbox-node');
  });

  it('guards v0.3.1 onboarding parity and public model source defaults', () => {
    for (const path of ['README.md', 'docs/architecture.md', 'docs/quickstart.md']) {
      const documentation = read(path);
      expectAllToContain(documentation, [
        'v0.3.1',
        '33-table PostgreSQL 16 schema',
        '10 migrations',
        '0010_v031_hardening.sql',
        'v0.3.0',
        '32-table PostgreSQL 16 schema',
        '9 migrations',
        '0009',
      ]);
    }

    const environmentExample = read('.env.example');
    expectAllToContain(environmentExample, [
      'DEFAULT_AGENT_BACKEND=codex',
      'DEFAULT_AGENT_MODEL=gpt-5-codex',
    ]);

    const sourceFiles = [
      ...listTypeScriptSourceFiles('apps/control-plane/src'),
      ...listTypeScriptSourceFiles('apps/web/src'),
      ...listTypeScriptSourceFiles('apps/worker/src'),
    ];
    expect(sourceFiles.length).toBeGreaterThan(0);
    for (const path of sourceFiles) {
      const source = read(path);
      expect(source).not.toContain('1zheai/');
      expect(source).not.toContain('auto/gpt-');
      expect(source).not.toContain('zhipu/');
    }
  });

  it('guards production Kubernetes templates and worker secret isolation', () => {
    const migration = read('deploy/k8s/helm/aidevos-open/templates/migration-job.yaml');
    const workspacePvc = read('deploy/k8s/helm/aidevos-open/templates/workspace-pvc.yaml');
    const ingress = read('deploy/k8s/helm/aidevos-open/templates/ingress.yaml');
    const worker = read('deploy/k8s/helm/aidevos-open/templates/worker-deployment.yaml');

    expect(migration).toContain('helm.sh/hook: pre-install,pre-upgrade');
    expect(migration).toContain('node');
    expect(migration).toContain('packages/db/dist/migrate.js');
    expect(workspacePvc).toContain('kind: PersistentVolumeClaim');
    expect(ingress).toContain('kind: Ingress');
    for (const forbiddenSecretBinding of ['DATABASE_URL', 'VAULT_TOKEN', 'OIDC_CLIENT_SECRET']) {
      expect(worker).not.toContain(forbiddenSecretBinding);
    }
  });
});
