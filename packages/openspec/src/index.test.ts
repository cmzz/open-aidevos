import { describe, expect, it } from 'vitest';
import {
  detectBatchPathOverlaps,
  lintOpenSpec,
  validateAndCompileWorkflow,
} from './index.js';

describe('@aidevos-open/openspec', () => {
  it('lints valid OpenSpecs and flags missing acceptance criteria or verification commands', () => {
    const ok = lintOpenSpec({
      changeKey: 'add-health-meta',
      title: 'Add health metadata',
      proposalMarkdown: '# Proposal',
      targetPaths: ['src/health.ts', 'tests/health.test.ts'],
      acceptanceCriteria: ['GET /healthz/meta returns 200'],
      verificationCommands: ['pnpm test'],
    });
    expect(ok.ready).toBe(true);
    expect(ok.sizeClass).toBe('S');
    expect(ok.bundleSha).toMatch(/^[0-9a-f]{64}$/);

    const bad = lintOpenSpec({
      changeKey: 'Bad Key',
      title: 'Broken',
      proposalMarkdown: '',
      targetPaths: [],
      acceptanceCriteria: [],
      verificationCommands: [],
    });
    expect(bad.ready).toBe(false);
    expect(bad.issues.some((i) => i.code === 'MISSING_ACCEPTANCE_CRITERIA')).toBe(true);
    expect(bad.issues.some((i) => i.code === 'MISSING_VERIFICATION_COMMANDS')).toBe(true);
  });

  it('detects overlapping paths across concurrent batch specs', () => {
    const conflicts = detectBatchPathOverlaps([
      {
        changeKey: 'spec-a',
        title: 'A',
        proposalMarkdown: 'A',
        targetPaths: ['src/auth.ts', 'src/a.ts'],
        acceptanceCriteria: ['ok'],
        verificationCommands: ['pnpm test'],
      },
      {
        changeKey: 'spec-b',
        title: 'B',
        proposalMarkdown: 'B',
        targetPaths: ['src/auth.ts', 'src/b.ts'],
        acceptanceCriteria: ['ok'],
        verificationCommands: ['pnpm test'],
      },
    ]);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]?.overlappingPaths).toEqual(['src/auth.ts']);
  });

  it('compiles acyclic SOP DAGs with bounded failure_loop and rejects forward cycles', () => {
    const compiled = validateAndCompileWorkflow({
      slug: 'standard-feature',
      version: 1,
      name: 'Standard Feature',
      nodes: [
        { key: 'implement', kind: 'agent', backend: 'claude-code' },
        { key: 'verify', kind: 'script', commands: ['pnpm test'] },
        { key: 'review', kind: 'human_gate' },
        { key: 'publish', kind: 'system', action: 'publish_pr' },
      ],
      edges: [
        { from: 'implement', to: 'verify', kind: 'success', maxLoops: 0 },
        { from: 'verify', to: 'implement', kind: 'failure_loop', maxLoops: 2 },
        { from: 'verify', to: 'review', kind: 'success', maxLoops: 0 },
        { from: 'review', to: 'publish', kind: 'success', maxLoops: 0 },
      ],
    });
    expect(compiled.entryNodeKeys).toEqual(['implement']);
    expect(compiled.topologicalOrder).toEqual(['implement', 'verify', 'review', 'publish']);

    expect(() =>
      validateAndCompileWorkflow({
        slug: 'cyclic',
        version: 1,
        name: 'Cyclic',
        nodes: [
          { key: 'a', kind: 'agent' },
          { key: 'b', kind: 'script' },
        ],
        edges: [
          { from: 'a', to: 'b', kind: 'success', maxLoops: 0 },
          { from: 'b', to: 'a', kind: 'success', maxLoops: 0 },
        ],
      }),
    ).toThrow(/cycle/i);
  });
});
