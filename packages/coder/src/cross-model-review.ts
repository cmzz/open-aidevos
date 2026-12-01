import type { CoderBackendName } from '@aidevos-open/contracts';

export type ReviewSeverity = 'blocker' | 'warning' | 'nit';

export interface ReviewFinding {
  severity: ReviewSeverity;
  file: string;
  message: string;
  scopeCreep?: boolean;
}

export interface CrossModelReviewReport {
  verdict: 'approve' | 'request_changes';
  summary: string;
  findings: ReviewFinding[];
}

export function parseCrossModelReview(rawOutput: string): CrossModelReviewReport {
  const fenced = rawOutput.match(/```json\s*([\s\S]*?)```/i);
  const candidate = fenced?.[1] ?? rawOutput.trim();
  const parsed = JSON.parse(candidate) as Partial<CrossModelReviewReport>;

  if (parsed.verdict !== 'approve' && parsed.verdict !== 'request_changes') {
    throw new Error('Cross-model review output missing valid verdict ("approve" | "request_changes")');
  }
  const findings = Array.isArray(parsed.findings) ? parsed.findings : [];
  return {
    verdict: parsed.verdict,
    summary: typeof parsed.summary === 'string' ? parsed.summary : '',
    findings: findings.map((f) => ({
      severity: f.severity === 'blocker' || f.severity === 'warning' ? f.severity : 'nit',
      file: String(f.file ?? 'unknown'),
      message: String(f.message ?? ''),
      scopeCreep: Boolean(f.scopeCreep),
    })),
  };
}

export function evaluateCrossModelGate(input: {
  implementerBackend: CoderBackendName;
  reviewerBackend: CoderBackendName;
  requireDifferentBackend: boolean;
  report: CrossModelReviewReport;
}): { passed: true } | { passed: false; reason: string; blockerCount: number } {
  if (input.requireDifferentBackend && input.implementerBackend === input.reviewerBackend) {
    return {
      passed: false,
      reason: `self_review_forbidden:${input.reviewerBackend}`,
      blockerCount: 0,
    };
  }
  const blockers = input.report.findings.filter((f) => f.severity === 'blocker');
  if (blockers.length > 0 || input.report.verdict === 'request_changes') {
    return {
      passed: false,
      reason: blockers.length > 0 ? 'cross_review_blockers' : 'cross_review_requested_changes',
      blockerCount: blockers.length,
    };
  }
  return { passed: true };
}
