import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { CrossModelReviewReport } from '@aidevos-open/coder';
import {
  buildSpecAuditorMissionPrompt,
  formatSpecAuditorFeedback,
  resolveReviewerModel,
} from './spec-auditor.js';

const temporaryDirectories: string[] = [];

function makeTemporaryDirectory(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-spec-auditor-'));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe('buildSpecAuditorMissionPrompt', () => {
  it('builds bounded OpenSpec, AGENTS, diff, and verification audit context', () => {
    const workdir = makeTemporaryDirectory();
    const specDirectory = path.join(workdir, 'openspec', 'changes', '046-auditor');
    fs.mkdirSync(specDirectory, { recursive: true });
    fs.writeFileSync(
      path.join(specDirectory, 'proposal.md'),
      '# Proposal\n## Acceptance Criteria\n1. Reject fail-open parsing.',
    );
    fs.writeFileSync(path.join(specDirectory, 'tasks.md'), '- [ ] Add parser tests');
    fs.writeFileSync(
      path.join(workdir, 'AGENTS.md'),
      '# AGENTS\nFail-Closed Verification and Zero-Secret Sandbox are mandatory.',
    );

    const prompt = buildSpecAuditorMissionPrompt({
      workdir,
      specChangeKey: '046-auditor',
      generation: 1,
      proposalMarkdown: undefined,
      gitDiff: `diff --git a/src/a.ts b/src/a.ts\n+${'x'.repeat(400)}`,
      changedFiles: ['packages/coder/src/cross-model-review.ts', 'packages/coder/src/cross-model-review.test.ts'],
      verificationReport: {
        commands: ['pnpm build', 'pnpm typecheck', 'pnpm test'],
        exitCode: 0,
      },
      targetPaths: ['packages/coder/src/cross-model-review.ts'],
      maxDiffChars: 80,
    });

    expect(prompt).toContain('independent, read-only `:ro` Spec Auditor');
    expect(prompt).toContain('OpenSpec proposal.md');
    expect(prompt).toContain('Reject fail-open parsing');
    expect(prompt).toContain('OpenSpec tasks.md');
    expect(prompt).toContain('Add parser tests');
    expect(prompt).toContain('AGENTS.md Engineering Guardrails');
    expect(prompt).toContain('Zero-Secret Sandbox');
    expect(prompt).toContain('packages/coder/src/cross-model-review.test.ts');
    expect(prompt).toContain('pnpm build');
    expect(prompt).toContain('[truncated');
    expect(prompt).toContain('empty-array `.every() === true`');
    expect(prompt).toContain('swallowed exceptions');
    expect(prompt).toContain('0-test shortcuts');
    expect(prompt).toContain('missing target paths');
    expect(prompt).toContain('Zero Commercialization');
    expect(prompt).toContain('Fail-Closed Verification');
    expect(prompt).toContain('Forge-Agnostic Core');
    expect(prompt).toContain('Lease Fencing');
    expect(prompt).toContain('OIDC Auth Posture');
    expect(prompt).toContain('"verdict": "request_changes"');
    expect(prompt).toContain('"status": "fail"');
    expect(prompt).toContain('"failOpenRisksFound": true');
    expect(prompt).toContain('"invariantsPreserved": false');
    expect(prompt).toContain('Echoing this schema can never spoof approval');
    expect(prompt.split('\n').filter((line) => line === '```json')).toHaveLength(1);
  });

  it('rejects unsafe change keys and missing grounded OpenSpec context', () => {
    const workdir = makeTemporaryDirectory();
    expect(() =>
      buildSpecAuditorMissionPrompt({
        workdir,
        specChangeKey: '../046-auditor',
        proposalMarkdown: 'proposal',
        tasksMarkdown: 'tasks',
        agentsMarkdown: 'agents',
        gitDiff: '',
        changedFiles: [],
        verificationReport: 'passed',
      }),
    ).toThrow(/Invalid specChangeKey/i);

    expect(() =>
      buildSpecAuditorMissionPrompt({
        workdir,
        specChangeKey: 'missing-change',
        proposalMarkdown: 'proposal',
        tasksMarkdown: 'tasks',
        gitDiff: '',
        changedFiles: [],
        verificationReport: 'passed',
      }),
    ).toThrow(/missing AGENTS\.md/i);
  });
});

describe('formatSpecAuditorFeedback', () => {
  it('formats failed criteria, findings, severity, file, and the exact gate reason', () => {
    const report: CrossModelReviewReport = {
      verdict: 'approve',
      summary: 'Incorrect self-approval',
      findings: [
        {
          severity: 'blocker',
          file: 'packages/coder/src/cross-model-review.ts',
          message: 'Reject failed acceptance criteria.',
        },
        {
          severity: 'warning',
          file: 'apps/worker/src/spec-auditor.ts',
          message: 'Keep prompt evidence bounded.',
          scopeCreep: false,
        },
      ],
      criteriaVerdicts: [
        {
          criterion: 'Fail-closed criteria enforcement',
          status: 'fail',
          evidence: 'packages/coder/src/cross-model-review.ts:220',
        },
      ],
      antiLazinessChecks: {
        testsAddedOrUpdated: false,
        failOpenRisksFound: true,
        invariantsPreserved: false,
      },
    };

    const feedback = formatSpecAuditorFeedback(report, {
      passed: false,
      reason: 'acceptance_criteria_failed',
      blockerCount: 1,
    });

    expect(feedback).toContain('Exact gate reason: acceptance_criteria_failed');
    expect(feedback).toContain('Failed acceptance criteria');
    expect(feedback).toContain('Fail-closed criteria enforcement');
    expect(feedback).toContain('packages/coder/src/cross-model-review.ts:220');
    expect(feedback).toContain('[blocker] packages/coder/src/cross-model-review.ts');
    expect(feedback).toContain('[warning] apps/worker/src/spec-auditor.ts');
    expect(feedback).toContain('tests were not added or updated');
    expect(feedback).toContain('fail-open risks were detected');
    expect(feedback).toContain('required invariants were not preserved');
    expect(feedback).toContain('next generation');
  });
});

describe('resolveReviewerModel', () => {
  it('never resolves logical route aliases as concrete reviewer models', () => {
    for (const modelRoute of [
      'review-independent',
      'coding-primary',
      'triage-primary',
      'spec-authoring',
    ]) {
      expect(resolveReviewerModel({ modelRoute }, {})).toBeUndefined();
      expect(
        resolveReviewerModel(
          { modelRoute: 'auto/gpt-5.6-sol' },
          { REVIEWER_AGENT_MODEL: modelRoute, CROSS_REVIEW_MODEL: 'coding-primary' },
        ),
      ).toBe('auto/gpt-5.6-sol');
    }
  });

  it('uses task model, reviewer environment routes, then concrete task model route in order', () => {
    expect(
      resolveReviewerModel(
        { model: '1zheai/mimo-v2.6-pro', modelRoute: 'review-independent' },
        { REVIEWER_AGENT_MODEL: 'claude-sonnet', CROSS_REVIEW_MODEL: 'gpt-5.6-sol' },
      ),
    ).toBe('1zheai/mimo-v2.6-pro');
    expect(
      resolveReviewerModel(
        { model: '   ', modelRoute: 'review-independent' },
        { REVIEWER_AGENT_MODEL: 'claude-sonnet', CROSS_REVIEW_MODEL: 'gpt-5.6-sol' },
      ),
    ).toBe('claude-sonnet');
    expect(
      resolveReviewerModel(
        { modelRoute: 'review-independent' },
        { CROSS_REVIEW_MODEL: 'gpt-5.6-sol' },
      ),
    ).toBe('gpt-5.6-sol');
    expect(
      resolveReviewerModel(
        { modelRoute: 'auto/gpt-5.6-sol' },
        { REVIEWER_AGENT_MODEL: 'review-independent', CROSS_REVIEW_MODEL: 'coding-primary' },
      ),
    ).toBe('auto/gpt-5.6-sol');
    expect(resolveReviewerModel({}, {})).toBeUndefined();
  });
});
