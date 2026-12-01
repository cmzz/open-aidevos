import { describe, expect, it } from 'vitest';
import type { SandboxHandle, SandboxProvider } from '@aidevos-open/contracts';
import { evaluateDiffPolicy } from './diff-policy.js';
import { reapOrphanSandboxes } from './docker-provider.js';

describe('003 Anti-Reward-Hacking diff policy & orphan sandbox reaper', () => {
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
});
