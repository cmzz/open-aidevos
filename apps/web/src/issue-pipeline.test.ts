import { describe, expect, it } from 'vitest';
import {
  badgeClassForIntakePhase,
  extractInvestigationSummary,
  formatIntakePhaseLabel,
  formatRunKindBadge,
  type EvidenceItem,
} from './issue-pipeline';

describe('formatIntakePhaseLabel', () => {
  it.each([
    ['triage_queued', 'Triage Queued'],
    ['investigating', 'Investigating'],
    ['awaiting_clarification', 'Awaiting Clarification'],
    ['spec_authoring', 'Spec Authoring'],
    ['spec_pr_open', 'Spec PR Open'],
    ['superseding', 'Superseding'],
    ['spec_merged', 'Spec Merged'],
    ['impl_dispatched', 'Impl Dispatched'],
    ['closed', 'Closed'],
  ])('formats canonical phase %s', (phase, expected) => {
    expect(formatIntakePhaseLabel(phase)).toBe(expected);
  });

  it('humanizes unknown phases and handles blank input', () => {
    expect(formatIntakePhaseLabel('  manual-review  ')).toBe('Manual review');
    expect(formatIntakePhaseLabel('')).toBe('Unknown Phase');
  });
});

describe('badgeClassForIntakePhase', () => {
  it.each([
    ['triage_queued', 'badge warn'],
    ['investigating', 'badge live-stage'],
    ['awaiting_clarification', 'badge warn'],
    ['spec_authoring', 'badge live-stage'],
    ['spec_pr_open', 'badge ok'],
    ['superseding', 'badge warn'],
    ['spec_merged', 'badge ok'],
    ['impl_dispatched', 'badge ok'],
    ['closed', 'badge'],
    ['unknown_phase', 'badge'],
  ])('maps phase %s to a stable badge class', (phase, expected) => {
    expect(badgeClassForIntakePhase(phase)).toBe(expected);
  });
});

describe('formatRunKindBadge', () => {
  it('labels spec-authoring runs as SPEC', () => {
    expect(formatRunKindBadge('spec_authoring')).toBe('SPEC');
    expect(formatRunKindBadge('spec-authoring')).toBe('SPEC');
    expect(formatRunKindBadge('SPEC')).toBe('SPEC');
  });

  it('labels implementation and legacy runs as IMPL', () => {
    expect(formatRunKindBadge('implementation')).toBe('IMPL');
    expect(formatRunKindBadge('')).toBe('IMPL');
    expect(formatRunKindBadge()).toBe('IMPL');
    expect(formatRunKindBadge('unknown')).toBe('IMPL');
  });
});

describe('extractInvestigationSummary', () => {
  it('extracts and normalizes a direct triage report', () => {
    const evidence: readonly EvidenceItem[] = [
      {
        kind: 'log',
        slot: 'investigation-log',
        payload: {
          classification: 'bug',
          confidence: 'HIGH',
          citations: [
            'src/parser.ts:17',
            { path: 'src/tokenizer.ts', line: 8 },
            { file: 'tests/parser.test.ts', line: 42 },
          ],
          clarifyingQuestions: [
            'Which input loses the value?',
            'Which input loses the value?',
            'Is this platform-specific?',
          ],
        },
      },
    ];

    expect(extractInvestigationSummary(evidence)).toEqual({
      classification: 'bug',
      confidence: 'HIGH',
      citations: ['src/parser.ts:17', 'src/tokenizer.ts:8', 'tests/parser.test.ts:42'],
      questions: ['Which input loses the value?', 'Is this platform-specific?'],
    });
  });

  it('reads nested reports and JSON-encoded investigation logs', () => {
    const report = {
      classification: 'feature',
      confidence: 'MEDIUM',
      codebaseCitations: [{ path: 'src/router.ts', line: 12 }],
      questions: ['Which route shape is expected?'],
    };
    const evidence: readonly EvidenceItem[] = [
      {
        kind: 'LOG',
        slot: 'triage-report',
        payload: {
          output: {
            report: JSON.stringify(report),
          },
        },
      },
    ];

    expect(extractInvestigationSummary(evidence)).toEqual({
      classification: 'feature',
      confidence: 'MEDIUM',
      citations: ['src/router.ts:12'],
      questions: ['Which route shape is expected?'],
    });
  });

  it('returns empty collections when optional evidence is absent', () => {
    const evidence: readonly EvidenceItem[] = [
      {
        kind: 'log',
        slot: 'investigate',
        payload: {
          report: {
            classification: 'docs',
            confidence: 'LOW',
          },
        },
      },
    ];

    expect(extractInvestigationSummary(evidence)).toEqual({
      classification: 'docs',
      confidence: 'LOW',
      citations: [],
      questions: [],
    });
  });

  it('ignores unrelated or malformed evidence safely', () => {
    expect(extractInvestigationSummary([])).toBeNull();
    expect(
      extractInvestigationSummary([
        {
          kind: 'verification',
          slot: 'investigation',
          payload: { classification: 'bug', confidence: 'HIGH' },
        },
      ]),
    ).toBeNull();
    expect(
      extractInvestigationSummary([
        {
          kind: 'log',
          slot: 'investigation',
          payload: { report: { classification: 'bug', confidence: 'HIGH', citations: 'not-json' } },
        },
      ]),
    ).toEqual({
      classification: 'bug',
      confidence: 'HIGH',
      citations: ['not-json'],
      questions: [],
    });
    expect(
      extractInvestigationSummary([
        {
          kind: 'log',
          slot: 'investigation',
          payload: '{not-valid-json',
        },
      ]),
    ).toBeNull();
    expect(
      extractInvestigationSummary([
        {
          kind: 'log',
          slot: 'investigation',
          payload: {
            report: {
              classification: '',
              confidence: 'HIGH',
            },
          },
        },
      ]),
    ).toBeNull();
  });
});
