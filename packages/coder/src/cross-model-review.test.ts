import { describe, expect, it } from 'vitest';
import { buildFreshContextCliPlan } from './cli-adapters.js';
import {
  evaluateCrossModelGate,
  inferModelFamily,
  parseCrossModelReview,
} from './cross-model-review.js';
import type { CrossModelReviewReport } from './cross-model-review.js';

describe('046 Independent Spec Auditor Cross-Review', () => {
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

  it('extracts the last valid report from realistic reverse-order CLI stdout', () => {
    const report = parseCrossModelReview(`codex exec 0.42.0
thinking.........................................................................
• Shell command: git diff --check
result: clean
\`\`\`json
{
  "verdict": "approve",
  "summary": "Earlier draft",
  "findings": [],
  "criteriaVerdicts": [
    { "criterion": "Earlier criterion", "status": "pass", "evidence": "src/old.ts:1" }
  ]
}
\`\`\`
token usage: input=1200 output=420

\`\`\`json
{
  "verdict": "request_changes",
  "summary": "Escaped braces {like this} and quoted \\"keys\\" remain inside JSON strings",
  "findings": [
    {
      "severity": "blocker",
      "file": "packages/coder/src/cross-model-review.ts",
      "message": "Preserve fail-closed parsing",
      "scopeCreep": false
    }
  ],
  "criteriaVerdicts": [
    {
      "criterion": "Reject malformed review output",
      "status": "fail",
      "evidence": "packages/coder/src/cross-model-review.ts:1"
    }
  ],
  "antiLazinessChecks": {
    "testsAddedOrUpdated": true,
    "failOpenRisksFound": true,
    "invariantsPreserved": true
  }
}
\`\`\`
completed in 8.2s
tokens used: 1,620`);

    expect(report.summary).toContain('Escaped braces');
    expect(report.criteriaVerdicts).toEqual([
      {
        criterion: 'Reject malformed review output',
        status: 'fail',
        evidence: 'packages/coder/src/cross-model-review.ts:1',
      },
    ]);
    expect(report.antiLazinessChecks?.failOpenRisksFound).toBe(true);
  });

  it('extracts direct and balanced JSON while ignoring braces inside strings and escapes', () => {
    const direct = parseCrossModelReview(`{
  "verdict": "approve",
  "summary": "Direct JSON with } and \\" escaped text",
  "findings": [],
  "criteriaVerdicts": [
    { "criterion": "Direct object is supported", "status": "pass", "evidence": "src/direct.ts:1" }
  ],
  "antiLazinessChecks": { "testsAddedOrUpdated": true, "invariantsPreserved": true }
}`);
    const balanced = parseCrossModelReview(`Claude 2.1
tool_use: Read(path="src/example.ts")
{"verdict":"approve","summary":"Balanced {brace} and \\"quote\\" handling","findings":[],"criteriaVerdicts":[{"criterion":"Balanced extraction","status":"pass","evidence":"src/example.ts:10"}]}
tokens: 420`);

    expect(direct.criteriaVerdicts?.[0]?.status).toBe('pass');
    expect(balanced.summary).toContain('Balanced {brace}');
    expect(balanced.criteriaVerdicts?.[0]?.evidence).toBe('src/example.ts:10');
  });

  it('extracts an embedded report after unmatched braces in CLI prose', () => {
    const report = parseCrossModelReview(`tool metadata: {unfinished
{"verdict":"approve","summary":"Recovered after prose","findings":[],"criteriaVerdicts":[{"criterion":"Embedded report","status":"pass","evidence":"src/embedded.ts:3"}]}
tool footer`);

    expect(report.summary).toBe('Recovered after prose');
    expect(report.criteriaVerdicts?.[0]?.evidence).toBe('src/embedded.ts:3');
  });

  it('fails closed on prose, malformed JSON, and malformed report schemas', () => {
    expect(() => parseCrossModelReview('The candidate looks good to me.')).toThrow(
      /Unable to extract a valid CrossModelReviewReport/i,
    );
    expect(() =>
      parseCrossModelReview('```json\n{"verdict":"approve","summary":"partial","findings":[]\n```'),
    ).toThrow(/Unable to extract a valid CrossModelReviewReport/i);
    expect(() =>
      parseCrossModelReview(
        JSON.stringify({
          verdict: 'approve',
          summary: 'Bad criterion',
          findings: [],
          criteriaVerdicts: [{ criterion: 'Missing status', status: 'maybe' }],
        }),
      ),
    ).toThrow(/Unable to extract a valid CrossModelReviewReport/i);
  });

  it('recognizes model-route families before backend hints', () => {
    expect(inferModelFamily('codex', '1zheai/mimo-v2.6-pro')).toBe('mimo');
    expect(inferModelFamily('codex', 'xiaomi/mimo')).toBe('mimo');
    expect(inferModelFamily('opencode', 'zhipu/glm-4.5')).toBe('glm');
    expect(inferModelFamily('internal-cli', 'meta/llama-4')).toBe('llama');
    expect(inferModelFamily('codex', 'mistralai/mistral-large')).toBe('mistral');
    expect(inferModelFamily('codex', 'anthropic/claude-sonnet')).toBe('anthropic');
    expect(inferModelFamily('claude-code', 'openai/gpt-5.6-sol')).toBe('openai');
    expect(inferModelFamily('claude-code', 'openai/o3-mini')).toBe('openai');
    expect(inferModelFamily('codex', 'google/gemini-3')).toBe('google');
    expect(inferModelFamily('codex', 'deepseek-v4')).toBe('deepseek');
    expect(inferModelFamily('codex', 'qwen3-max')).toBe('qwen');
  });

  it('allows same-CLI reviews only for different model families', () => {
    expect(
      evaluateCrossModelGate({
        implementerBackend: 'codex',
        reviewerBackend: 'codex',
        implementerModelRoute: '1zheai/mimo-v2.6-pro',
        reviewerModelRoute: 'auto/gpt-5.6-sol',
        requireHeterogeneousModel: true,
        report: { verdict: 'approve', summary: 'LGTM', findings: [] },
      }),
    ).toEqual({ passed: true });

    expect(
      evaluateCrossModelGate({
        implementerBackend: 'codex',
        reviewerBackend: 'codex',
        implementerModelRoute: 'auto/gpt-5.6-sol',
        reviewerModelRoute: 'auto/gpt-6.1-terra',
        requireDifferentBackend: true,
        report: { verdict: 'approve', summary: 'LGTM', findings: [] },
      }),
    ).toEqual({
      passed: false,
      reason: 'same_model_family_forbidden:openai',
      blockerCount: 0,
    });

    expect(
      evaluateCrossModelGate({
        implementerBackend: 'codex',
        reviewerBackend: 'codex',
        requireHeterogeneousModel: true,
        report: { verdict: 'approve', summary: 'LGTM', findings: [] },
      }),
    ).toEqual({
      passed: false,
      reason: 'self_review_forbidden:codex',
      blockerCount: 0,
    });
  });

  it('fails closed on failed criteria and anti-laziness risks despite approval', () => {
    const approvingReport: CrossModelReviewReport = {
      verdict: 'approve',
      summary: 'Claimed approval',
      findings: [],
    };

    expect(
      evaluateCrossModelGate({
        implementerBackend: 'claude-code',
        reviewerBackend: 'codex',
        requireHeterogeneousModel: true,
        report: {
          ...approvingReport,
          criteriaVerdicts: [
            { criterion: 'Criterion 1', status: 'pass', evidence: 'src/a.ts:1' },
            { criterion: 'Criterion 2', status: 'fail', evidence: 'src/b.ts:2' },
          ],
        },
      }),
    ).toEqual({ passed: false, reason: 'acceptance_criteria_failed', blockerCount: 1 });

    expect(
      evaluateCrossModelGate({
        implementerBackend: 'claude-code',
        reviewerBackend: 'codex',
        requireHeterogeneousModel: true,
        report: {
          ...approvingReport,
          antiLazinessChecks: { failOpenRisksFound: true, invariantsPreserved: true },
        },
      }),
    ).toEqual({ passed: false, reason: 'fail_open_risk_detected', blockerCount: 1 });

    expect(
      evaluateCrossModelGate({
        implementerBackend: 'claude-code',
        reviewerBackend: 'codex',
        requireHeterogeneousModel: true,
        report: {
          ...approvingReport,
          antiLazinessChecks: { failOpenRisksFound: false, invariantsPreserved: false },
        },
      }),
    ).toEqual({ passed: false, reason: 'fail_open_risk_detected', blockerCount: 1 });
  });
});
