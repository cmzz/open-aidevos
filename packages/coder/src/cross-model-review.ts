import type { CoderBackendName } from '@aidevos-open/contracts';

export type ReviewSeverity = 'blocker' | 'warning' | 'nit';

export interface ReviewFinding {
  severity: ReviewSeverity;
  file: string;
  message: string;
  scopeCreep?: boolean;
}

export interface CrossModelCriterionVerdict {
  criterion: string;
  status: 'pass' | 'fail';
  evidence?: string;
}

export interface AntiLazinessChecks {
  testsAddedOrUpdated?: boolean;
  failOpenRisksFound?: boolean;
  invariantsPreserved?: boolean;
}

export interface CrossModelReviewReport {
  verdict: 'approve' | 'request_changes';
  summary: string;
  findings: ReviewFinding[];
  criteriaVerdicts?: CrossModelCriterionVerdict[];
  antiLazinessChecks?: AntiLazinessChecks;
}

export type CrossModelGateResult =
  | { passed: true }
  | { passed: false; reason: string; blockerCount: number };

interface JsonCandidate {
  source: 'direct' | 'fenced' | 'balanced';
  offset: number;
  text: string;
}

function normalizeReviewFinding(value: unknown): ReviewFinding | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const finding = value as Record<string, unknown>;
  return {
    severity:
      finding.severity === 'blocker' || finding.severity === 'warning'
        ? finding.severity
        : 'nit',
    file: String(finding.file ?? 'unknown'),
    message: String(finding.message ?? ''),
    scopeCreep: Boolean(finding.scopeCreep),
  };
}

function normalizeCriterionVerdict(value: unknown): CrossModelCriterionVerdict | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const verdict = value as Record<string, unknown>;
  if (typeof verdict.criterion !== 'string' || verdict.criterion.trim() === '') return null;
  if (verdict.status !== 'pass' && verdict.status !== 'fail') return null;
  if (verdict.evidence !== undefined && typeof verdict.evidence !== 'string') return null;

  return {
    criterion: verdict.criterion.trim(),
    status: verdict.status,
    ...(verdict.evidence !== undefined ? { evidence: verdict.evidence } : {}),
  };
}

function normalizeAntiLazinessChecks(value: unknown): AntiLazinessChecks | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const checks = value as Record<string, unknown>;
  const normalized: AntiLazinessChecks = {};

  for (const key of ['testsAddedOrUpdated', 'failOpenRisksFound', 'invariantsPreserved'] as const) {
    const check = checks[key];
    if (check === undefined) continue;
    if (typeof check !== 'boolean') return null;
    normalized[key] = check;
  }

  return normalized;
}

function normalizeCrossModelReview(value: unknown): CrossModelReviewReport | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const parsed = value as Record<string, unknown>;

  if (parsed.verdict !== 'approve' && parsed.verdict !== 'request_changes') return null;
  if (typeof parsed.summary !== 'string' || !Array.isArray(parsed.findings)) return null;

  const findings: ReviewFinding[] = [];
  for (const finding of parsed.findings) {
    const normalizedFinding = normalizeReviewFinding(finding);
    if (!normalizedFinding) return null;
    findings.push(normalizedFinding);
  }

  let criteriaVerdicts: CrossModelCriterionVerdict[] | undefined;
  if (parsed.criteriaVerdicts !== undefined) {
    if (!Array.isArray(parsed.criteriaVerdicts)) return null;
    criteriaVerdicts = [];
    for (const criterionVerdict of parsed.criteriaVerdicts) {
      const normalizedCriterionVerdict = normalizeCriterionVerdict(criterionVerdict);
      if (!normalizedCriterionVerdict) return null;
      criteriaVerdicts.push(normalizedCriterionVerdict);
    }
  }

  let antiLazinessChecks: AntiLazinessChecks | undefined;
  if (parsed.antiLazinessChecks !== undefined) {
    const normalizedChecks = normalizeAntiLazinessChecks(parsed.antiLazinessChecks);
    if (!normalizedChecks) return null;
    antiLazinessChecks = normalizedChecks;
  }

  return {
    verdict: parsed.verdict,
    summary: parsed.summary,
    findings,
    ...(criteriaVerdicts !== undefined ? { criteriaVerdicts } : {}),
    ...(antiLazinessChecks !== undefined ? { antiLazinessChecks } : {}),
  };
}

function extractFencedJsonCandidates(rawOutput: string): JsonCandidate[] {
  const candidates: JsonCandidate[] = [];
  const fencedPattern = /```(json)?[ \t]*\r?\n?([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;

  while ((match = fencedPattern.exec(rawOutput)) !== null) {
    candidates.push({
      source: 'fenced',
      offset: match.index,
      text: match[2]?.trim() ?? '',
    });
  }

  return candidates.reverse();
}

function extractBalancedJsonCandidates(rawOutput: string): JsonCandidate[] {
  const candidates: JsonCandidate[] = [];
  const starts: number[] = [];
  let inString = false;
  let escaped = false;

  for (let index = 0; index < rawOutput.length; index += 1) {
    const character = rawOutput[index];
    if (character === undefined) continue;

    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (character === '\\') {
        escaped = true;
      } else if (character === '"') {
        inString = false;
      }
      continue;
    }

    if (character === '"') {
      inString = true;
    } else if (character === '{') {
      starts.push(index);
    } else if (character === '}' && starts.length > 0) {
      const start = starts.pop();
      if (start !== undefined) {
        candidates.push({
          source: 'balanced',
          offset: start,
          text: rawOutput.slice(start, index + 1),
        });
      }
    }
  }

  return candidates.reverse();
}

function collectJsonCandidates(rawOutput: string): JsonCandidate[] {
  const candidates: JsonCandidate[] = [
    ...extractFencedJsonCandidates(rawOutput),
    ...extractBalancedJsonCandidates(rawOutput),
  ];
  const trimmed = rawOutput.trim();
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    candidates.push({
      source: 'direct',
      offset: rawOutput.indexOf(trimmed),
      text: trimmed,
    });
  }

  return candidates.sort((left, right) => {
    if (right.offset !== left.offset) return right.offset - left.offset;
    const sourcePriority: Record<JsonCandidate['source'], number> = {
      direct: 0,
      fenced: 1,
      balanced: 2,
    };
    return sourcePriority[left.source] - sourcePriority[right.source];
  });
}

function extractStreamJsonText(rawOutput: string): string[] {
  const lines = rawOutput
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return [];

  const extracted: string[] = [];
  for (const line of lines) {
    let envelope: unknown;
    try {
      envelope = JSON.parse(line);
    } catch {
      return [];
    }

    if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) return [];
    const parsed = envelope as Record<string, unknown>;
    if (typeof parsed.result === 'string') {
      extracted.push(parsed.result);
    }

    const message = parsed.message;
    if (!message || typeof message !== 'object' || Array.isArray(message)) continue;
    const content = (message as Record<string, unknown>).content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (!block || typeof block !== 'object' || Array.isArray(block)) continue;
      const parsedBlock = block as Record<string, unknown>;
      if (parsedBlock.type === 'text' && typeof parsedBlock.text === 'string') {
        extracted.push(parsedBlock.text);
      }
    }
  }

  return extracted;
}

export function parseCrossModelReview(rawOutput: string): CrossModelReviewReport {
  const streamJsonText = extractStreamJsonText(rawOutput);
  const candidateOutput = streamJsonText.length > 0 ? streamJsonText.join('\n') : rawOutput;
  for (const candidate of collectJsonCandidates(candidateOutput)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(candidate.text);
    } catch {
      continue;
    }

    const report = normalizeCrossModelReview(parsed);
    if (report) return report;
  }

  throw new Error(
    'Unable to extract a valid CrossModelReviewReport from model output; expected strict JSON with verdict, summary, and findings',
  );
}

export function inferModelFamily(backend: CoderBackendName, modelRoute?: string): string {
  const routeTokens = new Set(
    (modelRoute ?? '')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(Boolean),
  );
  const modelFamilies: Array<{ family: string; aliases: string[] }> = [
    { family: 'mimo', aliases: ['mimo', 'xiaomi'] },
    { family: 'glm', aliases: ['glm', 'zhipu'] },
    { family: 'llama', aliases: ['llama', 'meta'] },
    { family: 'mistral', aliases: ['mistral', 'mixtral'] },
    { family: 'anthropic', aliases: ['claude', 'anthropic'] },
    { family: 'openai', aliases: ['gpt', 'o1', 'o3', 'o4', 'openai'] },
    { family: 'google', aliases: ['gemini', 'google'] },
    { family: 'deepseek', aliases: ['deepseek'] },
    { family: 'qwen', aliases: ['qwen'] },
  ];

  for (const modelFamily of modelFamilies) {
    const matchesRoute = modelFamily.aliases.some((alias) => {
      if (routeTokens.has(alias)) return true;
      return (
        alias.length >= 3 &&
        alias !== 'meta' &&
        [...routeTokens].some((token) => token.startsWith(alias))
      );
    });
    if (matchesRoute) return modelFamily.family;
  }

  const backendFamilies: Partial<Record<CoderBackendName, string>> = {
    'claude-code': 'anthropic',
    codex: 'openai',
  };
  const backendFamily = backendFamilies[backend];
  if (backendFamily) return backendFamily;
  return backend;
}

export function evaluateCrossModelGate(input: {
  implementerBackend: CoderBackendName;
  reviewerBackend: CoderBackendName;
  implementerModelRoute?: string;
  reviewerModelRoute?: string;
  requireDifferentBackend?: boolean;
  requireHeterogeneousModel?: boolean;
  report: CrossModelReviewReport;
}): CrossModelGateResult {
  const requiresIndependentReviewer =
    input.requireHeterogeneousModel === true || input.requireDifferentBackend === true;
  if (requiresIndependentReviewer) {
    const hasBothModelRoutes = Boolean(
      input.implementerModelRoute?.trim() && input.reviewerModelRoute?.trim(),
    );
    if (input.implementerBackend === input.reviewerBackend && !hasBothModelRoutes) {
      return {
        passed: false,
        reason: `self_review_forbidden:${input.reviewerBackend}`,
        blockerCount: 0,
      };
    }
    const implFamily = inferModelFamily(input.implementerBackend, input.implementerModelRoute);
    const revFamily = inferModelFamily(input.reviewerBackend, input.reviewerModelRoute);
    if (implFamily === revFamily) {
      return {
        passed: false,
        reason: `same_model_family_forbidden:${revFamily}`,
        blockerCount: 0,
      };
    }
  }

  const failedCriteria =
    input.report.criteriaVerdicts?.filter((criterion) => criterion.status === 'fail') ?? [];
  if (failedCriteria.length > 0) {
    return {
      passed: false,
      reason: 'acceptance_criteria_failed',
      blockerCount: failedCriteria.length,
    };
  }

  if (
    input.report.antiLazinessChecks?.failOpenRisksFound === true ||
    input.report.antiLazinessChecks?.invariantsPreserved === false
  ) {
    return {
      passed: false,
      reason: 'fail_open_risk_detected',
      blockerCount: 1,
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
