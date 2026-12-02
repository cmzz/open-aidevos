import { describe, expect, it } from 'vitest';
import {
  formatSandboxStageLabel,
  formatStepDurationMs,
  isRedundantMilestoneChunk,
  stripAnsiCodes,
} from './log-format';

describe('formatSandboxStageLabel', () => {
  it.each([
    ['hydrate_started', 'Hydrating dependencies'],
    ['agent_started', 'Running agent'],
    ['agent_completed', 'Agent complete'],
    ['verifier_started', 'Verifying candidate'],
    ['verifier_completed', 'Verification complete'],
  ])('formats the known %s milestone', (stage, expected) => {
    expect(formatSandboxStageLabel(stage)).toBe(expected);
  });

  it('humanizes unknown stage names and handles empty values', () => {
    expect(formatSandboxStageLabel('bundle_uploaded')).toBe('Bundle uploaded');
    expect(formatSandboxStageLabel('  custom-stage  ')).toBe('Custom stage');
    expect(formatSandboxStageLabel('')).toBe('Unknown stage');
  });
});

describe('formatStepDurationMs', () => {
  it('formats sub-second, second, and minute durations compactly', () => {
    expect(formatStepDurationMs('2026-12-02T10:00:00.000Z', '2026-12-02T10:00:00.250Z')).toBe('+250ms');
    expect(formatStepDurationMs('2026-12-02T10:00:00.000Z', '2026-12-02T10:00:01.700Z')).toBe('+1.7s');
    expect(formatStepDurationMs('2026-12-02T10:00:00.000Z', '2026-12-02T10:03:12.000Z')).toBe('+3m 12s');
    expect(formatStepDurationMs('2026-12-02T10:00:00.000Z', '2026-12-02T12:03:12.000Z')).toBe('+2h 3m');
  });

  it('returns null without a previous timestamp or for invalid and reversed timestamps', () => {
    expect(formatStepDurationMs(undefined, '2026-12-02T10:00:00.000Z')).toBeNull();
    expect(formatStepDurationMs('not-a-date', '2026-12-02T10:00:00.000Z')).toBeNull();
    expect(formatStepDurationMs('2026-12-02T10:00:00.000Z', 'not-a-date')).toBeNull();
    expect(formatStepDurationMs('2026-12-02T10:00:01.000Z', '2026-12-02T10:00:00.000Z')).toBeNull();
  });
});

describe('isRedundantMilestoneChunk', () => {
  it('recognizes stage-only milestone chunks after ANSI cleanup and trimming', () => {
    expect(isRedundantMilestoneChunk('hydrate_started', 'hydrate_started')).toBe(true);
    expect(isRedundantMilestoneChunk('hydrate_started', '  hydrate_started  ')).toBe(true);
    expect(isRedundantMilestoneChunk('agent_started', '\u001B[32magent_started\u001B[0m')).toBe(true);
    expect(isRedundantMilestoneChunk('agent_started', '')).toBe(true);
  });

  it('keeps substantive log output', () => {
    expect(isRedundantMilestoneChunk('agent_started', 'Agent process started successfully')).toBe(false);
    expect(isRedundantMilestoneChunk('verifier_completed', '\u001B[32mPASS\u001B[0m')).toBe(false);
  });
});

describe('stripAnsiCodes', () => {
  it('removes CSI and OSC sequences while preserving text layout', () => {
    const coloredText = '\u001B[1;32mready\u001B[0m\nnext line';
    const titledText = '\u001B]0;worker title\u0007status\u001B]8;;https://example.test\u001B\\link';

    expect(stripAnsiCodes(coloredText)).toBe('ready\nnext line');
    expect(stripAnsiCodes(titledText)).toBe('statuslink');
  });
});
