import { describe, expect, it } from 'vitest';
import {
  buildOpenSpecArchivePath,
  planBatchExecutionWaves,
  planBoundedRebaseGeneration,
} from './batch-waves.js';

describe('008 Batch Wave Planner, Bounded Rebase & OpenSpec Archival', () => {
  it('packs disjoint specs into parallel Wave 1 and separates overlapping specs into Wave 2', () => {
    const plan = planBatchExecutionWaves([
      {
        changeKey: 'spec-a',
        title: 'A',
        proposalMarkdown: '',
        targetPaths: ['src/auth.ts'],
        acceptanceCriteria: ['ok'],
        verificationCommands: ['pnpm test'],
      },
      {
        changeKey: 'spec-b',
        title: 'B',
        proposalMarkdown: '',
        targetPaths: ['src/auth.ts', 'src/session.ts'],
        acceptanceCriteria: ['ok'],
        verificationCommands: ['pnpm test'],
      },
      {
        changeKey: 'spec-c',
        title: 'C',
        proposalMarkdown: '',
        targetPaths: ['src/metrics.ts'],
        acceptanceCriteria: ['ok'],
        verificationCommands: ['pnpm test'],
      },
    ]);

    expect(plan.conflictCount).toBe(1);
    expect(plan.waves).toEqual([
      { waveIndex: 1, changeKeys: ['spec-a', 'spec-c'] },
      { waveIndex: 2, changeKeys: ['spec-b'] },
    ]);
  });

  it('enforces bounded rebase generation bumping and formats OpenSpec archive paths', () => {
    const ok = planBoundedRebaseGeneration({
      orgSlug: 'core',
      runId: 'run-1234567890',
      currentGeneration: 1,
      rebasesUsed: 0,
      maxRebases: 1,
      newBaseSha: 'f'.repeat(40),
    });
    expect(ok).toMatchObject({
      allowed: true,
      nextGeneration: 2,
      supersedeOldPrState: 'stale',
      requiresReverification: true,
      requiresReapproval: true,
    });

    const denied = planBoundedRebaseGeneration({
      orgSlug: 'core',
      runId: 'run-1234567890',
      currentGeneration: 2,
      rebasesUsed: 1,
      maxRebases: 1,
      newBaseSha: 'e'.repeat(40),
    });
    expect(denied).toEqual({ allowed: false, reason: 'rebase_budget_exhausted' });

    expect(
      buildOpenSpecArchivePath('001-repo-native-openspec-sync', new Date('2026-12-01T12:00:00Z')),
    ).toBe('openspec/changes/archive/2026-12-01-001-repo-native-openspec-sync');
  });
});
