import { describe, expect, it } from 'vitest';
import { buildFreshContextCliPlan } from './cli-adapters.js';
import { evaluateCrossModelGate, parseCrossModelReview } from './cross-model-review.js';

describe('006 Multi-CLI Fresh-Context & Cross-Model Adversarial Review', () => {
  it('builds fresh-context read-only CLI plans with cross-backend secret isolation', () => {
    const codexPlan = buildFreshContextCliPlan({
      backend: 'codex',
      prompt: 'Audit diff',
      model: 'gpt-5-codex',
      readOnly: true,
      baseEnv: {
        OPENAI_API_KEY: 'sk-oai',
        ANTHROPIC_API_KEY: 'sk-ant',
        DATABASE_URL: 'postgres://forbidden',
      },
    });
    expect(codexPlan.executable).toBe('codex');
    expect(codexPlan.args).toContain('--ephemeral');
    expect(codexPlan.args).toContain('read-only');
    expect(codexPlan.env.OPENAI_API_KEY).toBe('sk-oai');
    expect(codexPlan.env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(codexPlan.env.DATABASE_URL).toBeUndefined();

    const claudePlan = buildFreshContextCliPlan({
      backend: 'claude-code',
      prompt: 'Implement spec',
      model: 'claude-sonnet',
      readOnly: false,
      baseEnv: { ANTHROPIC_API_KEY: 'sk-ant', OPENAI_API_KEY: 'sk-oai' },
    });
    expect(claudePlan.args).toContain('--no-session-persistence');
    expect(claudePlan.env.OPENAI_API_KEY).toBeUndefined();
  });

  it('enforces reviewer independence and blocks on blocker findings', () => {
    const report = parseCrossModelReview(`
\`\`\`json
{
  "verdict": "request_changes",
  "summary": "Missing auth check",
  "findings": [
    { "severity": "blocker", "file": "src/auth.ts", "message": "Token not verified", "scopeCreep": false }
  ]
}
\`\`\`
    `);

    expect(
      evaluateCrossModelGate({
        implementerBackend: 'claude-code',
        reviewerBackend: 'claude-code',
        requireDifferentBackend: true,
        report: { verdict: 'approve', summary: 'ok', findings: [] },
      }),
    ).toEqual({ passed: false, reason: 'self_review_forbidden:claude-code', blockerCount: 0 });

    expect(
      evaluateCrossModelGate({
        implementerBackend: 'claude-code',
        reviewerBackend: 'codex',
        requireDifferentBackend: true,
        report,
      }),
    ).toEqual({ passed: false, reason: 'cross_review_blockers', blockerCount: 1 });

    expect(
      evaluateCrossModelGate({
        implementerBackend: 'claude-code',
        reviewerBackend: 'codex',
        requireDifferentBackend: true,
        report: { verdict: 'approve', summary: 'LGTM', findings: [] },
      }),
    ).toEqual({ passed: true });
  });
});
