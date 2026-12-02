import { describe, expect, it } from 'vitest';
import type { SandboxHandle, SandboxProvider } from '@aidevos-open/contracts';
import {
  evaluateCodeAntiLaziness,
  evaluateDiffPolicy,
  evaluateRawDiffPolicy,
  parseGitRawDiffZ,
} from './diff-policy.js';
import { reapOrphanSandboxes, shouldMountWorkspaceReadOnly } from './docker-provider.js';

describe('003 Anti-Reward-Hacking diff policy & orphan sandbox reaper', () => {
  it('mounts a requested gateway-only Docker workspace read-only', () => {
    expect(shouldMountWorkspaceReadOnly({ network: 'gateway-only', readOnlyWorkspace: true })).toBe(true);
    expect(shouldMountWorkspaceReadOnly({ network: 'gateway-only' })).toBe(false);
  });

  it('blocks protected test/CI tampering, out-of-scope edits, and CBSE .git/hooks injections', () => {
    const clean = evaluateDiffPolicy({
      changedFiles: ['tests/health.test.ts', 'tests/auth.spec.ts'],
      immutablePaths: ['.github/workflows/**', '.gitlab-ci.yml'],
      allowedWriteGlobs: ['tests/**', '**/*.test.*', '**/*.spec.*'],
    });
    expect(clean.allowed).toBe(true);

    const tampered = evaluateDiffPolicy({
      changedFiles: [
        '.github/workflows/ci.yml',
        'src/prod.ts',
        '.husky/pre-commit',
      ],
      immutablePaths: ['.github/workflows/**'],
      allowedWriteGlobs: ['tests/**'],
    });
    expect(tampered.allowed).toBe(false);
    expect(tampered.violations.map((v) => v.code)).toEqual([
      'IMMUTABLE_PATH_TAMPER',
      'OUT_OF_ALLOWED_WRITE_SCOPE',
      'OUT_OF_ALLOWED_WRITE_SCOPE',
      'CBSE_FORBIDDEN_PATH',
    ]);
  });

  it('reaps orphaned managed containers whose attempt keys are no longer active', async () => {
    const terminatedIds: string[] = [];
    const fakeProvider: SandboxProvider = {
      name: 'docker',
      async hydrate() {
        throw new Error('unused');
      },
      async start() {
        throw new Error('unused');
      },
      async observe() {
        throw new Error('unused');
      },
      async *listManaged() {
        const handles: SandboxHandle[] = [
          { sandboxId: 'c-active', provider: 'docker', attemptKey: 'att-active', startedAt: '' },
          { sandboxId: 'c-orphan-1', provider: 'docker', attemptKey: 'att-dead-1', startedAt: '' },
          { sandboxId: 'c-orphan-2', provider: 'docker', attemptKey: 'att-dead-2', startedAt: '' },
        ];
        for (const h of handles) yield h;
      },
      async terminate(h) {
        terminatedIds.push(h.sandboxId);
      },
    };

    const reaped = await reapOrphanSandboxes(fakeProvider, 'w1', new Set(['att-active']));
    expect(reaped).toEqual(['c-orphan-1', 'c-orphan-2']);
    expect(terminatedIds).toEqual(['c-orphan-1', 'c-orphan-2']);
  });

  it('parses renames and rejects unsafe paths and tree modes', () => {
    const raw = ':100644 100644 a b R100\0safe/old.ts\0outside/new.ts\0';
    expect(parseGitRawDiffZ(raw)[0]).toMatchObject({ oldPath: 'safe/old.ts', path: 'outside/new.ts', status: 'R100' });
    expect(evaluateRawDiffPolicy({ rawDiffZ: raw, allowedWriteGlobs: ['safe/**'] }).allowed).toBe(false);
    for (const [oldMode, newMode, forbidExecutables] of [['100644', '120000', false], ['160000', '160000', false], ['100644', '100755', true]] as const) {
      const result = evaluateRawDiffPolicy({ rawDiffZ: `:${oldMode} ${newMode} a b M\0src/file\0`, forbidExecutables });
      expect(result.allowed).toBe(false);
    }
  });
});

describe('045 deterministic code anti-laziness gates', () => {
  it('reports every untouched exact target path for a 028a-style shortcut', () => {
    const result = evaluateCodeAntiLaziness({
      changedFiles: [
        'packages/sandbox/src/diff-policy.ts',
        'packages/sandbox/src/diff-policy.test.ts',
      ],
      declaredTargetPaths: [
        'packages/sandbox/src/diff-policy.ts',
        'packages/sandbox/src/diff-policy.test.ts',
        'apps/worker/src/index.ts',
        'apps/worker/src/anti-laziness.test.ts',
      ],
    });

    expect(result.allowed).toBe(false);
    expect(result.violations).toEqual([
      {
        code: 'MISSING_TARGET_PATH',
        path: 'apps/worker/src/index.ts',
        message: 'Declared target path "apps/worker/src/index.ts" has no changed file.',
      },
      {
        code: 'MISSING_TARGET_PATH',
        path: 'apps/worker/src/anti-laziness.test.ts',
        message:
          'Declared target path "apps/worker/src/anti-laziness.test.ts" has no changed file.',
      },
    ]);
  });

  it('matches directory prefixes and globs while normalizing (new), ./, and / annotations', () => {
    const compliant = evaluateCodeAntiLaziness({
      changedFiles: [
        'packages/forge/src/github/client.ts',
        'apps/web/src/app.ts',
        'services/api/src/index.ts',
        'services/api/src/index.test.ts',
      ],
      declaredTargetPaths: [
        '/packages/forge/src/ (new)',
        './apps/web/src/*.ts',
        'services/api/src/index.ts(new)',
      ],
    });
    expect(compliant).toEqual({ allowed: true, violations: [] });

    const untouchedPrefixes = evaluateCodeAntiLaziness({
      changedFiles: [
        'packages/forge/src-old/client.ts',
        'apps/web/src/app.tsx',
        'tests/fixture.test.ts',
      ],
      declaredTargetPaths: ['packages/forge/src/', 'apps/web/src/*.ts'],
    });
    expect(untouchedPrefixes.allowed).toBe(false);
    expect(untouchedPrefixes.violations.map((violation) => violation.path)).toEqual([
      'packages/forge/src/',
      'apps/web/src/*.ts',
    ]);
  });

  it('rejects a 030b-style production source change with zero test delta', () => {
    const result = evaluateCodeAntiLaziness({
      changedFiles: ['src/parser.ts', 'src/parser.mjs'],
      declaredTargetPaths: ['src/parser.ts', 'src/parser.mjs'],
    });

    expect(result.allowed).toBe(false);
    expect(result.violations).toEqual([
      {
        code: 'MISSING_TEST_DELTA',
        path: 'src/parser.ts',
        message:
          'Production source changed without a test-file delta: src/parser.ts, src/parser.mjs. ' +
          'Add or update at least one test file.',
      },
    ]);
  });

  it('allows docs, OpenSpec, YAML, and JSON-only changes without a test delta', () => {
    const result = evaluateCodeAntiLaziness({
      changedFiles: [
        'README.md',
        'CHANGELOG.md',
        'openspec/changes/045/proposal.md',
        'docs/architecture.md',
        '.github/workflows/ci.yml',
        'tsconfig.json',
      ],
    });

    expect(result).toEqual({ allowed: true, violations: [] });
  });

  it('rejects an empty candidate diff', () => {
    expect(evaluateCodeAntiLaziness({ changedFiles: [] })).toEqual({
      allowed: false,
      violations: [
        {
          code: 'EMPTY_CANDIDATE_DIFF',
          message: 'Candidate diff is empty; implementation changes are required.',
        },
      ],
    });
  });

  it('accepts a compliant candidate that covers every target and adds tests', () => {
    const result = evaluateCodeAntiLaziness({
      changedFiles: [
        'packages/sandbox/src/diff-policy.ts',
        'packages/sandbox/src/diff-policy.test.ts',
        'apps/worker/src/index.ts',
        'apps/worker/src/anti-laziness.test.ts',
      ],
      declaredTargetPaths: [
        'packages/sandbox/src/diff-policy.ts',
        'packages/sandbox/src/diff-policy.test.ts',
        'apps/worker/src/index.ts',
        'apps/worker/src/anti-laziness.test.ts',
      ],
    });

    expect(result).toEqual({ allowed: true, violations: [] });
  });

  it('honors explicit target-coverage and test-delta opt-outs', () => {
    const withoutCoverage = evaluateCodeAntiLaziness({
      changedFiles: ['src/parser.ts', 'src/parser.test.ts'],
      declaredTargetPaths: ['src/other.ts'],
      enforceTargetPathCoverage: false,
    });
    expect(withoutCoverage).toEqual({ allowed: true, violations: [] });

    const withoutTestDelta = evaluateCodeAntiLaziness({
      changedFiles: ['src/parser.ts'],
      requireTestsForSourceChanges: false,
    });
    expect(withoutTestDelta).toEqual({ allowed: true, violations: [] });
  });
});
