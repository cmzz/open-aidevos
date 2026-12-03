import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  scanOpenSpecChangesFromDir,
  writeContentAddressedSpecBundle,
} from './repo-scanner.js';

describe('@aidevos-open/openspec repo-native scanner', () => {
  it('dogfoods aidevos-open repository itself and discovers all Wave 1-4 OpenSpecs (001-013) ready', () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const repoRoot = path.resolve(here, '../../..');
    const result = scanOpenSpecChangesFromDir(repoRoot);

    expect(result.hasInRepoWorkflowPolicy).toBe(true);
    expect(result.rejected).toEqual([]);
    expect(result.discovered.map((d) => d.changeKey)).toEqual(
      expect.arrayContaining([
        '001-repo-native-openspec-sync',
        '002-pg-dag-scheduler-and-lease-fencing',
        '003-two-phase-docker-sandbox-and-worker',
        '004-sha-bound-attestation-and-multi-forge-publish',
        '005-fleet-console-live-wiring-and-compose-e2e',
        '006-multi-cli-fresh-context-and-cross-model-review',
        '007-enterprise-oidc-rls-and-llm-gateway',
        '008-multi-pr-merge-train-and-auto-rebase',
        '009-k8s-job-kata-scale-and-fault-injection-gates',
        '010-durable-pg-control-plane-and-worker-auth',
        '011-git-pinned-sync-and-sandboxed-coder-verifier',
        '012-fail-closed-evidence-and-idempotent-publish',
        '013-compose-quickstart-ci-and-self-dogfood',
      ]),
    );

    for (const change of result.discovered) {
      expect(change.lint.ready).toBe(true);
      expect(change.bundleSha).toMatch(/^[0-9a-f]{64}$/);
      expect(change.spec.targetPaths.length).toBeGreaterThan(0);
      expect(change.spec.acceptanceCriteria.length).toBeGreaterThan(0);
      expect(change.spec.verificationCommands.length).toBeGreaterThan(0);
    }
  });

  it('ignores archive/, rejects symlinks fail-closed, and writes content-addressed bundles', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-openspec-scan-'));
    try {
      const validDir = path.join(tmpRoot, 'openspec', 'changes', 'valid-change');
      const archivedDir = path.join(tmpRoot, 'openspec', 'changes', 'archive', 'old-change');
      const evilDir = path.join(tmpRoot, 'openspec', 'changes', 'symlink-change');
      const outsideSecret = path.join(tmpRoot, 'outside-secret.txt');

      fs.mkdirSync(validDir, { recursive: true });
      fs.mkdirSync(archivedDir, { recursive: true });
      fs.mkdirSync(evilDir, { recursive: true });

      fs.writeFileSync(outsideSecret, 'SECRET_DATA', 'utf8');
      fs.writeFileSync(
        path.join(validDir, 'proposal.md'),
        '# Proposal: Valid\n\n## Target Paths\n- `src/a.ts`\n\n## Acceptance Criteria\n- Returns 200\n\n## Verification Commands\n- `pnpm test`\n',
      );
      fs.writeFileSync(path.join(archivedDir, 'proposal.md'), '# Archived\n');
      fs.writeFileSync(path.join(evilDir, 'proposal.md'), '# Evil\n');
      fs.symlinkSync(outsideSecret, path.join(evilDir, 'leak.md'));

      const scan = scanOpenSpecChangesFromDir(tmpRoot);
      expect(scan.discovered.map((d) => d.changeKey)).toEqual(['valid-change']);
      expect(scan.rejected).toHaveLength(1);
      expect(scan.rejected[0]).toMatchObject({
        changeKey: 'symlink-change',
        code: 'SYMLINK_ESCAPE_FORBIDDEN',
      });

      const storeDir = path.join(tmpRoot, 'objects');
      const stored = writeContentAddressedSpecBundle(storeDir, scan.discovered[0]!, 'a'.repeat(40));
      expect(stored.bundleSha).toBe(scan.discovered[0]!.bundleSha);
      expect(fs.existsSync(stored.bundleUri.replace(/^file:\/\//, ''))).toBe(true);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('extracts verification commands only from the verification section', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-openspec-section-'));
    try {
      const changeDir = path.join(tmpRoot, 'openspec', 'changes', 'section-scoped');
      fs.mkdirSync(changeDir, { recursive: true });
      fs.writeFileSync(
        path.join(changeDir, 'proposal.md'),
        [
          '# Proposal: Section scoped commands',
          '',
          '## Target Paths',
          '- `src/example.ts`',
          '',
          '## Acceptance Criteria',
          '- The implementation can be checked with `pnpm should-not-run`.',
          '',
          '## Verification Commands',
          '- `pnpm test`',
          '- `pnpm typecheck`',
          '',
          '## Notes',
          '- `pnpm also-should-not-run` is documentation only.',
        ].join('\n'),
      );

      const scan = scanOpenSpecChangesFromDir(tmpRoot);
      expect(scan.discovered).toHaveLength(1);
      expect(scan.discovered[0]!.spec.verificationCommands).toEqual([
        'pnpm test',
        'pnpm typecheck',
      ]);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('preserves node commands from explicit verification sections and keeps prose ignored', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-openspec-node-'));
    try {
      const changeDir = path.join(tmpRoot, 'openspec', 'changes', 'node-verification-commands');
      fs.mkdirSync(changeDir, { recursive: true });
      fs.writeFileSync(
        path.join(changeDir, 'proposal.md'),
        [
          '# Proposal: Node verification commands',
          '',
          '## Target Paths',
          '- `packages/openspec/src/repo-scanner.ts`',
          '',
          '## Acceptance Criteria',
          '- Prose outside the verification section mentions `node scripts/ignored.mjs`.',
          '',
          '## Verification Commands',
          '- `node --test tests/health.test.mjs`',
          '- `node -e "process.exit(0)"`',
          '- `pnpm test && node --test tests/chained.test.mjs`',
          '',
          '## Notes',
          '- `node scripts/also-ignored.mjs` remains documentation.',
        ].join('\n'),
      );

      const scan = scanOpenSpecChangesFromDir(tmpRoot);
      expect(scan.discovered).toHaveLength(1);
      expect(scan.discovered[0]!.spec.verificationCommands).toEqual([
        'node --test tests/health.test.mjs',
        'node -e "process.exit(0)"',
        'pnpm test',
        'node --test tests/chained.test.mjs',
      ]);
      expect(scan.discovered[0]!.lint.ready).toBe(true);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('does not extract Docker image tags as verification commands', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-openspec-image-tag-'));
    try {
      const changeDir = path.join(tmpRoot, 'openspec', 'changes', 'image-tag-regression');
      fs.mkdirSync(changeDir, { recursive: true });
      fs.writeFileSync(
        path.join(changeDir, 'proposal.md'),
        [
          '# Proposal: Docker image tag regression',
          '',
          '## Target Paths',
          '- `packages/openspec/src/repo-scanner.ts`',
          '',
          '## Acceptance Criteria',
          '- Uses the `node:22-alpine` container image.',
          '',
          '## Verification Commands',
          '- `node:22-alpine`',
          '- `node --test tests/health.test.mjs`',
          '- `pnpm test`',
        ].join('\n'),
      );

      const scan = scanOpenSpecChangesFromDir(tmpRoot);
      expect(scan.discovered).toHaveLength(1);
      expect(scan.discovered[0]!.spec.verificationCommands).toEqual([
        'node --test tests/health.test.mjs',
        'pnpm test',
      ]);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
