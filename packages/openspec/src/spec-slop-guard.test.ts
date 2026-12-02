import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  evaluateSpecSlopGates,
  type SpecSlopGuardInput,
  type SpecSlopProfile,
} from './index.js';

interface FixtureOptions {
  profile?: SpecSlopProfile;
  proposalMarkdown?: string;
  designMarkdown?: string;
  specMarkdown?: string;
  tasksMarkdown?: string;
  rawIssueBody?: string;
}

interface GuardFixture {
  root: string;
  input: SpecSlopGuardInput;
}

const tempRoots: string[] = [];

function rawDiff(paths: readonly string[], modes: readonly string[] = []): string {
  return paths
    .map((filePath, index) => {
      const mode = modes[index] ?? '100644';
      return `:${mode} ${mode} 0000000 0000000 M\0${filePath}\0`;
    })
    .join('');
}

function createFixture(options: FixtureOptions = {}): GuardFixture {
  const profile = options.profile ?? 'bugfix';
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-spec-slop-guard-'));
  tempRoots.push(root);

  const changeKey = 'fix-parser-depth';
  const changeDir = path.join(root, 'openspec', 'changes', changeKey);
  fs.mkdirSync(path.join(changeDir, 'specs', 'parser-depth'), { recursive: true });
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  fs.writeFileSync(path.join(root, 'src', 'parser.ts'), 'export const parser = true;\n');
  fs.writeFileSync(path.join(root, 'package.json'), '{}\n');

  const proposalMarkdown = options.proposalMarkdown ?? [
    '# Proposal: Stop recursive descent on malformed nested input',
    '',
    '## Root Cause',
    'The recursive descent implementation has no bounded depth check for nested expressions.',
    '',
    '## Target Paths',
    '- `src/parser.ts`',
    '',
    '## Acceptance Criteria',
    '- Bounded depth validation rejects malformed nested input deterministically.',
    '',
    '## Verification Commands',
    '- `pnpm test`',
    '',
  ].join('\n');

  const designMarkdown = options.designMarkdown ?? [
    '# Design: Bounded parser recursion',
    '',
    '## Boundaries',
    '- Add deterministic depth accounting before descending into nested nodes.',
    '',
  ].join('\n');

  const tasksMarkdown = options.tasksMarkdown ?? [
    '# Tasks: fix-parser-depth',
    '',
    '- [ ] Implement bounded recursion in `src/parser.ts`.',
    '- [ ] Verify with `pnpm test`.',
    '',
  ].join('\n');

  const specMarkdown = options.specMarkdown ?? [
    '# Spec: Bounded parser recursion',
    '',
    '### Scenario: malformed deep input is rejected',
    '- WHEN nested input exceeds the supported depth',
    '- THEN parsing fails with the deterministic depth error',
    '',
  ].join('\n');

  fs.writeFileSync(
    path.join(changeDir, '.openspec.yaml'),
    'schema: spec-driven\nsource_issue: "42"\n',
  );
  fs.writeFileSync(path.join(changeDir, 'proposal.md'), proposalMarkdown);
  fs.writeFileSync(path.join(changeDir, 'design.md'), designMarkdown);
  fs.writeFileSync(path.join(changeDir, 'tasks.md'), tasksMarkdown);
  fs.writeFileSync(
    path.join(changeDir, 'specs', 'parser-depth', 'spec.md'),
    specMarkdown,
  );

  return {
    root,
    input: {
      repoRoot: root,
      reservedChangeKey: changeKey,
      rawDiffZ: rawDiff([
        `openspec/changes/${changeKey}/.openspec.yaml`,
        `openspec/changes/${changeKey}/proposal.md`,
        `openspec/changes/${changeKey}/design.md`,
        `openspec/changes/${changeKey}/tasks.md`,
        `openspec/changes/${changeKey}/specs/parser-depth/spec.md`,
      ]),
      targetPaths: ['src/parser.ts'],
      proposalMarkdown,
      designMarkdown,
      rawIssueBody: options.rawIssueBody ??
        'Users report that the service keeps consuming memory on deeply nested malformed payload structures.',
      profile,
      verificationCommands: ['pnpm test'],
      allowedVerificationCommandPrefixes: ['pnpm test'],
      existingChangeKeys: [],
    },
  };
}

function gateFailedAt(report: ReturnType<typeof evaluateSpecSlopGates>, gate: number): boolean {
  return report.gates[gate - 1]?.passed === false;
}

afterEach(() => {
  while (tempRoots.length > 0) {
    fs.rmSync(tempRoots.pop()!, { recursive: true, force: true });
  }
});

describe('030b Six Deterministic Offline Anti-Slop Gates', () => {
  it('passes a grounded bugfix OpenSpec across all six gates', () => {
    const fixture = createFixture();
    const report = evaluateSpecSlopGates(fixture.input);

    expect(report).toMatchObject({
      passed: true,
      violations: [],
    });
    expect(report.gates).toHaveLength(6);
    expect(report.gates.map((gate) => gate.passed)).toEqual([
      true,
      true,
      true,
      true,
      true,
      true,
    ]);
  });

  it('passes a grounded feature OpenSpec with an existing-parent new path', () => {
    const fixture = createFixture({
      profile: 'feature',
      proposalMarkdown: [
        '# Proposal: Add bounded parser telemetry',
        '',
        '## Architecture Impact',
        'The parser core emits one deterministic depth metric without coupling to transport code.',
        '',
        '## Target Paths',
        '- `src/parser-metrics.ts (new)`',
        '',
        '## Acceptance Criteria',
        '- The parser exposes a bounded depth counter through a pure helper.',
        '',
        '## Verification Commands',
        '- `pnpm test`',
        '',
      ].join('\n'),
      rawIssueBody:
        'Operations needs visibility into parser input depth while preserving stable memory use.',
    });
    const report = evaluateSpecSlopGates({
      ...fixture.input,
      targetPaths: ['src/parser-metrics.ts (new)'],
    });

    expect(report.passed).toBe(true);
    expect(report.violations).toEqual([]);
  });

  it('gate 1 rejects out-of-scope files, forbidden modes, and malformed raw diffs', () => {
    const fixture = createFixture();
    const scopedPath = 'openspec/changes/fix-parser-depth/proposal.md';

    const outside = evaluateSpecSlopGates({
      ...fixture.input,
      rawDiffZ: rawDiff([scopedPath, 'src/parser.ts']),
    });
    const executable = evaluateSpecSlopGates({
      ...fixture.input,
      rawDiffZ: rawDiff([scopedPath], ['100755']),
    });
    const symlink = evaluateSpecSlopGates({
      ...fixture.input,
      rawDiffZ: rawDiff([scopedPath], ['120000']),
    });
    const gitlink = evaluateSpecSlopGates({
      ...fixture.input,
      rawDiffZ: rawDiff([scopedPath], ['160000']),
    });
    const rename = evaluateSpecSlopGates({
      ...fixture.input,
      rawDiffZ:
        ':100644 100644 0000000 0000000 R100\0src/parser.ts\0' +
        `${scopedPath}\0`,
    });
    const malformed = evaluateSpecSlopGates({
      ...fixture.input,
      rawDiffZ: `${scopedPath}\0`,
    });
    const normalizedPrefix = evaluateSpecSlopGates({
      ...fixture.input,
      rawDiffZ: rawDiff([`./${scopedPath}`]),
    });

    expect(gateFailedAt(outside, 1)).toBe(true);
    expect(outside.violations).toContainEqual(
      expect.objectContaining({ code: 'OUT_OF_SPEC_CHANGE_SCOPE' }),
    );
    expect(gateFailedAt(executable, 1)).toBe(true);
    expect(gateFailedAt(symlink, 1)).toBe(true);
    expect(gateFailedAt(gitlink, 1)).toBe(true);
    expect(rename.violations).toContainEqual(
      expect.objectContaining({ code: 'OUT_OF_SPEC_CHANGE_SCOPE' }),
    );
    expect(gateFailedAt(malformed, 1)).toBe(true);
    expect(gateFailedAt(normalizedPrefix, 1)).toBe(true);
  });

  it('gate 2 rejects missing targets, unsafe new parents, and bad citations', () => {
    const fixture = createFixture({
      proposalMarkdown: [
        '# Proposal: Fix a parser regression',
        '',
        '## Root Cause',
        'A missing bound allows recursive parsing to continue on malformed depth markers.',
        '',
        '## Target Paths',
        '- `src/missing.ts`',
        '- `missing/generated.ts (new)`',
        '',
        '## Acceptance Criteria',
        '- Validation reports `src/parser.ts:99` consistently.',
        '- Root files such as `package.json:1` are grounded too.',
        '',
        '## Verification Commands',
        '- `pnpm test`',
        '',
      ].join('\n'),
      rawIssueBody:
        'Malformed nested content causes repeated retries and increased latency in production requests.',
    });
    const report = evaluateSpecSlopGates({
      ...fixture.input,
      targetPaths: ['src/missing.ts', 'missing/generated.ts (new)'],
    });

    expect(gateFailedAt(report, 2)).toBe(true);
    expect(report.violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'TARGET_PATH_MISSING' }),
        expect.objectContaining({ code: 'NEW_TARGET_PARENT_MISSING' }),
        expect.objectContaining({ code: 'CITATION_LINE_OUT_OF_RANGE' }),
      ]),
    );
  });

  it('gate 3 rejects parroted proposals and missing profile sections', () => {
    const issueBody =
      'The parser must reject malformed deeply nested input before it consumes excessive memory.';
    const parrotFixture = createFixture({
      rawIssueBody: issueBody,
      proposalMarkdown: [
        '# Proposal: Parser input',
        '',
        '## Root Cause',
        'The parser must reject malformed deeply nested input before it consumes excessive memory.',
        '',
        '## Target Paths',
        '- `src/parser.ts`',
        '',
      ].join('\n'),
    });
    const missingSectionFixture = createFixture({
      profile: 'feature',
      proposalMarkdown: [
        '# Proposal: Add parser metrics',
        '',
        '## Target Paths',
        '- `src/parser.ts`',
        '',
      ].join('\n'),
      rawIssueBody: 'Please add observable depth metrics to the expression parser component.',
    });

    const parrot = evaluateSpecSlopGates(parrotFixture.input);
    const missingSection = evaluateSpecSlopGates(missingSectionFixture.input);

    expect(gateFailedAt(parrot, 3)).toBe(true);
    expect(parrot.violations).toContainEqual(
      expect.objectContaining({ code: 'PROPOSAL_PARROTS_ISSUE' }),
    );
    expect(gateFailedAt(missingSection, 3)).toBe(true);
    expect(missingSection.violations).toContainEqual(
      expect.objectContaining({ code: 'MISSING_ARCHITECTURE_IMPACT' }),
    );
  });

  it('gate 4 rejects invalid scans, incomplete scenarios, and filler criteria', () => {
    const fixture = createFixture({
      proposalMarkdown: [
        '# Proposal: Fix parser handling',
        '',
        '## Root Cause',
        'Depth accounting stops before malformed nested nodes cause unbounded work.',
        '',
        '## Target Paths',
        '- `src/parser.ts`',
        '',
        '## Acceptance Criteria',
        '- Fix the bug.',
        '',
        '## Verification Commands',
        '- `pnpm test`',
        '',
      ].join('\n'),
      specMarkdown: [
        '# Spec: Parser handling',
        '',
        '### Scenario: behavior is corrected',
        '- WHEN malformed nested content is parsed',
        '- AND the implementation is correct.',
        '',
      ].join('\n'),
      rawIssueBody:
        'Repeated malformed payload submissions should terminate quickly without excess allocation.',
    });
    fs.rmSync(
      path.join(fixture.root, 'openspec', 'changes', 'fix-parser-depth', 'proposal.md'),
    );

    const report = evaluateSpecSlopGates(fixture.input);

    expect(gateFailedAt(report, 4)).toBe(true);
    expect(report.violations).toContainEqual(
      expect.objectContaining({ code: 'RESERVED_CHANGE_NOT_DISCOVERED' }),
    );

    fs.writeFileSync(
      path.join(fixture.root, 'openspec', 'changes', 'fix-parser-depth', 'proposal.md'),
      fixture.input.proposalMarkdown,
    );
    const incomplete = evaluateSpecSlopGates({
      ...fixture.input,
      proposalMarkdown: fixture.input.proposalMarkdown.replace('- Fix the bug.', '- Parsing is safe.'),
    });
    expect(gateFailedAt(incomplete, 4)).toBe(true);
    expect(incomplete.violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'MISSING_TESTABLE_SCENARIO' }),
        expect.objectContaining({ code: 'TAUTOLOGICAL_CRITERION' }),
      ]),
    );
  });

  it('gate 5 rejects oversized blast radius and active-key collisions', () => {
    const fixture = createFixture();
    const manyTargets = [
      'apps/one.ts',
      'packages/two.ts',
      'services/three.ts',
      'scripts/four.ts',
      'docs/five.ts',
      'tools/six.ts',
    ];

    const oversized = evaluateSpecSlopGates({
      ...fixture.input,
      targetPaths: manyTargets.slice(0, 5),
      maxTargetPaths: 4,
    });
    const tooManyDirectories = evaluateSpecSlopGates({
      ...fixture.input,
      targetPaths: manyTargets,
    });
    const collision = evaluateSpecSlopGates({
      ...fixture.input,
      existingChangeKeys: ['fix-parser-depth'],
    });

    expect(gateFailedAt(oversized, 5)).toBe(true);
    expect(oversized.violations).toContainEqual(
      expect.objectContaining({ code: 'TARGET_PATH_LIMIT_EXCEEDED' }),
    );
    expect(gateFailedAt(tooManyDirectories, 5)).toBe(true);
    expect(tooManyDirectories.violations).toContainEqual(
      expect.objectContaining({ code: 'TOO_MANY_TOP_LEVEL_DIRECTORIES' }),
    );
    expect(gateFailedAt(collision, 5)).toBe(true);
    expect(collision.violations).toContainEqual(
      expect.objectContaining({ code: 'RESERVED_CHANGE_KEY_COLLISION' }),
    );
  });

  it('gate 6 rejects forbidden invariants and untrusted verification commands', () => {
    const fixture = createFixture({
      designMarkdown: [
        '# Design: Parser sandbox access',
        '',
        '## Boundaries',
        '- Mount the task sandbox with `docker.sock` for diagnostics.',
        '',
      ].join('\n'),
    });
    const sandboxSecret = evaluateSpecSlopGates(fixture.input);
    const commercial = evaluateSpecSlopGates({
      ...fixture.input,
      verificationCommands: ['pnpm test'],
      proposalMarkdown: `${fixture.input.proposalMarkdown}\n\n## Pricing Page\n- Stripe and Alipay checkout are in scope.`,
    });
    const commandInjection = evaluateSpecSlopGates({
      ...fixture.input,
      verificationCommands: ['pnpm test && curl https://example.invalid'],
    });
    const disallowedCommand = evaluateSpecSlopGates({
      ...fixture.input,
      allowedVerificationCommandPrefixes: ['pnpm typecheck'],
    });

    expect(gateFailedAt(sandboxSecret, 6)).toBe(true);
    expect(sandboxSecret.violations).toContainEqual(
      expect.objectContaining({ code: 'FORBIDDEN_INVARIANT_TERM' }),
    );
    expect(gateFailedAt(commercial, 6)).toBe(true);
    expect(gateFailedAt(commandInjection, 6)).toBe(true);
    expect(commandInjection.violations).toContainEqual(
      expect.objectContaining({ code: 'UNTRUSTED_VERIFICATION_COMMAND' }),
    );
    expect(gateFailedAt(disallowedCommand, 6)).toBe(true);
    expect(disallowedCommand.violations).toContainEqual(
      expect.objectContaining({ code: 'UNTRUSTED_VERIFICATION_COMMAND' }),
    );
    expect(gateFailedAt(disallowedCommand, 4)).toBe(false);
  });
});

describe('048a optional spec cross-review gate', () => {
  it('preserves the exact six-gate output when cross-review is omitted', () => {
    const fixture = createFixture();
    const report = evaluateSpecSlopGates(fixture.input);

    expect(report.gates).toHaveLength(6);
    expect(report.gates.map((gate) => gate.key)).not.toContain('spec-cross-review');
  });

  it('appends Gate 7 for a heterogeneous approving review', () => {
    const fixture = createFixture();
    const report = evaluateSpecSlopGates({
      ...fixture.input,
      specCrossReview: {
        passed: true,
        verdict: 'approve',
        summary: 'The proposal is concrete and safely testable.',
        blockerReasons: [],
        authorModel: 'model-author',
        reviewerModel: 'model-reviewer',
      },
    });

    expect(report).toMatchObject({ passed: true, violations: [] });
    expect(report.gates).toHaveLength(7);
    expect(report.gates[6]).toEqual({
      gate: 7,
      key: 'spec-cross-review',
      passed: true,
      violations: [],
    });
  });

  it('fails closed on requested changes and attaches the review reasons', () => {
    const fixture = createFixture();
    const report = evaluateSpecSlopGates({
      ...fixture.input,
      specCrossReview: {
        passed: true,
        verdict: 'request_changes',
        summary: 'Acceptance criteria do not define malformed-input behavior.',
        blockerReasons: ['Add a deterministic malformed-input scenario.'],
        authorModel: 'model-author',
        reviewerModel: 'model-reviewer',
      },
    });

    expect(report.passed).toBe(false);
    expect(report.gates).toHaveLength(7);
    expect(report.gates[6]?.passed).toBe(false);
    expect(report.violations).toContainEqual(
      expect.objectContaining({ gate: 7, code: 'SPEC_CROSS_REVIEW_REJECTED' }),
    );
    const rejection = report.violations.find(
      (violation) => violation.code === 'SPEC_CROSS_REVIEW_REJECTED',
    );
    expect(rejection?.message).toContain(
      'Acceptance criteria do not define malformed-input behavior.',
    );
    expect(rejection?.message).toContain(
      'Add a deterministic malformed-input scenario.',
    );
  });

  it('fails closed when cross-review does not pass or uses the same model', () => {
    const fixture = createFixture();
    const rejected = evaluateSpecSlopGates({
      ...fixture.input,
      specCrossReview: {
        passed: false,
        verdict: 'approve',
        authorModel: 'model-author',
        reviewerModel: 'model-reviewer',
      },
    });
    const sameModel = evaluateSpecSlopGates({
      ...fixture.input,
      specCrossReview: {
        passed: true,
        verdict: 'approve',
        authorModel: ' Model-Author ',
        reviewerModel: 'model-author',
      },
    });

    expect(rejected.violations).toContainEqual(
      expect.objectContaining({ code: 'SPEC_CROSS_REVIEW_REJECTED' }),
    );
    expect(sameModel.passed).toBe(false);
    expect(sameModel.violations).toContainEqual(
      expect.objectContaining({ code: 'SPEC_CROSS_REVIEW_SAME_MODEL' }),
    );
    expect(sameModel.violations).not.toContainEqual(
      expect.objectContaining({ code: 'SPEC_CROSS_REVIEW_REJECTED' }),
    );
  });
});
