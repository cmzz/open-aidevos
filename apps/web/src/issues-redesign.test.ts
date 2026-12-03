import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  filterIssueIntakes,
  resolvePrimaryIssueAction,
  summarizeGateStates,
  type AntiSlopGateState,
  type AntiSlopGateStatus,
  type IssueFilterTab,
} from './features/issues/IssuesPage';
import { enUS } from './lib/locales/en-US';
import { zhCN } from './lib/locales/zh-CN';
import type { IssueIntake } from './lib/types';

const currentDirectory = path.dirname(fileURLToPath(import.meta.url));

function makeIntake(
  id: string,
  phase: string,
  metadata?: Record<string, unknown>,
): IssueIntake {
  return {
    id,
    issueNumber: id,
    issueUrl: null,
    title: `Issue ${id}`,
    reservedChangeKey: `change-${id}`,
    profile: id === 'feature' ? 'feature' : 'bugfix',
    phase,
    autoImplRequested: false,
    ...(metadata ? { metadata } : {}),
  };
}

function makeGate(status: AntiSlopGateStatus, key = 'gate'): AntiSlopGateState {
  return {
    key,
    labelKey: 'issues.gate.scopeLock',
    status,
  };
}

describe('issue filter helpers', () => {
  const intakes = [
    makeIntake('12', 'awaiting_clarification'),
    makeIntake('23', 'triage_queued'),
    makeIntake('34', 'investigating'),
    makeIntake('45', 'spec_pr_open'),
    makeIntake('56', 'spec_merged'),
    makeIntake('67', 'impl_dispatched'),
    makeIntake('78', 'closed'),
  ];

  it.each<[IssueFilterTab, string[]]>([
    ['all', ['12', '23', '34', '45', '56', '67', '78']],
    ['clarification', ['12']],
    ['inProgress', ['23', '34']],
    ['specPrOpen', ['45']],
    ['landed', ['56', '67', '78']],
  ])('filters the %s phase bucket', (tab, expectedIds) => {
    expect(filterIssueIntakes(intakes, tab, '').map((intake) => intake.id)).toEqual(expectedIds);
  });

  it('matches issue number, title, and reserved change key case-insensitively', () => {
    const searchable = [
      {
        ...makeIntake('42', 'triage_queued'),
        title: 'Parser Regression',
        reservedChangeKey: 'change-ABC',
      },
      makeIntake('99', 'spec_pr_open'),
    ];

    expect(filterIssueIntakes(searchable, 'all', '42').map((intake) => intake.id)).toEqual(['42']);
    expect(filterIssueIntakes(searchable, 'all', 'parser reg').map((intake) => intake.id)).toEqual([
      '42',
    ]);
    expect(filterIssueIntakes(searchable, 'all', 'CHANGE-abc').map((intake) => intake.id)).toEqual([
      '42',
    ]);
    expect(filterIssueIntakes(searchable, 'all', 'missing')).toEqual([]);
  });
});

describe('gate summaries', () => {
  it('summarizes all pending gates with a fixed total of seven', () => {
    const gates = Array.from({ length: 7 }, (_, index) => makeGate('pending', `pending-${index}`));
    expect(summarizeGateStates(gates)).toEqual({
      passed: 0,
      failed: 0,
      pending: 7,
      total: 7,
    });
  });

  it('summarizes mixed pass, fail, and pending states', () => {
    const gates = [
      makeGate('pass', 'pass-1'),
      makeGate('pass', 'pass-2'),
      makeGate('pass', 'pass-3'),
      makeGate('fail', 'fail-1'),
      makeGate('fail', 'fail-2'),
      makeGate('pending', 'pending-1'),
      makeGate('pending', 'pending-2'),
    ];
    expect(summarizeGateStates(gates)).toEqual({
      passed: 3,
      failed: 2,
      pending: 2,
      total: 7,
    });
  });

  it('summarizes all seven passing gates', () => {
    const gates = Array.from({ length: 7 }, (_, index) => makeGate('pass', `pass-${index}`));
    expect(summarizeGateStates(gates)).toEqual({
      passed: 7,
      failed: 0,
      pending: 0,
      total: 7,
    });
  });
});

describe('primary issue action resolution', () => {
  it.each([
    [makeIntake('1', 'awaiting_clarification'), 'clarify'],
    [makeIntake('2', 'spec_pr_open', { specPrUrl: 'https://example.test/spec/2' }), 'open_spec_pr'],
    [makeIntake('3', 'spec_pr_open'), 'inspect'],
    [makeIntake('4', 'triage_queued'), 'author_spec'],
    [makeIntake('5', 'investigating'), 'author_spec'],
    [makeIntake('6', 'spec_authoring'), 'author_spec'],
    [makeIntake('7', 'superseding'), 'author_spec'],
    [makeIntake('8', 'spec_merged'), 'inspect'],
    [makeIntake('9', 'impl_dispatched'), 'inspect'],
    [makeIntake('10', 'closed'), 'inspect'],
  ] as const)('resolves the action for intake %s', (intake, expectedAction) => {
    expect(resolvePrimaryIssueAction(intake)).toBe(expectedAction);
  });
});

describe('issues redesign contract', () => {
  it('keeps en-US and zh-CN message keys fully paired', () => {
    expect(Object.keys(zhCN).sort()).toEqual(Object.keys(enUS).sort());
  });

  it('uses the detail drawer and localizes decomposition validation', () => {
    const source = readFileSync(
      path.join(currentDirectory, 'features', 'issues', 'IssuesPage.tsx'),
      'utf8',
    );

    expect(source).toContain('<Drawer');
    expect(source).toContain('width="lg"');
    expect(source).toContain('id="clarification-qa"');
    expect(source).toContain('sm:grid-cols-2');
    expect(source).toContain("t('issues.decompose.validation.required')");
    expect(source).toContain("t('issues.decompose.validation.maximum')");
    expect(source).not.toContain('Enter at least one child spec title.');
    expect(source).not.toContain('Epic decomposition supports at most 10 child specs.');
    expect(source).not.toContain('<details');
  });
});
