export type CriteriaVerdictStatus = 'pass' | 'fail';

export type AntiLazinessViolationCode =
  | 'MISSING_TARGET_PATH'
  | 'MISSING_TEST_DELTA'
  | 'EMPTY_CANDIDATE_DIFF';

export interface AuditorEvidenceRecord {
  payload?: unknown;
}

export interface CriteriaVerdict {
  criterion: string;
  status: CriteriaVerdictStatus;
  evidence?: string;
}

export interface AntiLazinessChecks {
  testsAddedOrUpdated?: boolean;
  failOpenRisksFound?: boolean;
  invariantsPreserved?: boolean;
}

export interface AntiLazinessViolation {
  code: AntiLazinessViolationCode;
  message: string;
  path?: string;
}

export interface AuditorView {
  criteriaVerdicts: CriteriaVerdict[];
  antiLazinessChecks: AntiLazinessChecks | null;
  antiLazinessViolations: AntiLazinessViolation[];
}

type UnknownRecord = Record<string, unknown>;

const nestedContainerKeys = ['output', 'crossModelReview', 'report', 'review', 'result'] as const;
const antiLazinessViolationCodes = new Set<AntiLazinessViolationCode>([
  'MISSING_TARGET_PATH',
  'MISSING_TEST_DELTA',
  'EMPTY_CANDIDATE_DIFF',
]);

function asRecord(value: unknown): UnknownRecord | null {
  let candidate = value;
  if (typeof candidate === 'string') {
    try {
      candidate = JSON.parse(candidate);
    } catch {
      return null;
    }
  }
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return null;
  return candidate as UnknownRecord;
}

function asArray(value: unknown): unknown[] {
  let candidate = value;
  if (typeof candidate === 'string') {
    try {
      candidate = JSON.parse(candidate);
    } catch {
      return [];
    }
  }
  return Array.isArray(candidate) ? candidate : [];
}

function collectPayloadContainers(payload: unknown): UnknownRecord[] {
  const containers: UnknownRecord[] = [];
  const visited = new Set<UnknownRecord>();

  function visit(value: unknown): void {
    const record = asRecord(value);
    if (!record || visited.has(record)) return;
    visited.add(record);
    containers.push(record);
    for (const key of nestedContainerKeys) {
      visit(record[key]);
    }
  }

  visit(payload);
  return containers;
}

function normalizeCriteriaVerdict(value: unknown): CriteriaVerdict | null {
  const record = asRecord(value);
  if (!record) return null;
  const criterion = typeof record.criterion === 'string' ? record.criterion.trim() : '';
  const rawStatus = typeof record.status === 'string' ? record.status.trim().toLowerCase() : '';
  if (!criterion || (rawStatus !== 'pass' && rawStatus !== 'fail')) return null;

  const evidence = typeof record.evidence === 'string' ? record.evidence.trim() : '';
  return {
    criterion,
    status: rawStatus,
    ...(evidence ? { evidence } : {}),
  };
}

function normalizeAntiLazinessChecks(value: unknown): AntiLazinessChecks | null {
  const record = asRecord(value);
  if (!record) return null;
  const checks: AntiLazinessChecks = {};

  if (typeof record.testsAddedOrUpdated === 'boolean') {
    checks.testsAddedOrUpdated = record.testsAddedOrUpdated;
  }
  if (typeof record.failOpenRisksFound === 'boolean') {
    checks.failOpenRisksFound = record.failOpenRisksFound;
  }
  if (typeof record.invariantsPreserved === 'boolean') {
    checks.invariantsPreserved = record.invariantsPreserved;
  }

  return Object.keys(checks).length > 0 ? checks : null;
}

function mergeAntiLazinessChecks(
  current: AntiLazinessChecks | null,
  incoming: AntiLazinessChecks | null,
): AntiLazinessChecks | null {
  if (!incoming) return current;
  const merged: AntiLazinessChecks = { ...(current ?? {}) };

  if (incoming.testsAddedOrUpdated !== undefined) {
    merged.testsAddedOrUpdated =
      merged.testsAddedOrUpdated === undefined
        ? incoming.testsAddedOrUpdated
        : merged.testsAddedOrUpdated && incoming.testsAddedOrUpdated;
  }
  if (incoming.failOpenRisksFound !== undefined) {
    merged.failOpenRisksFound =
      merged.failOpenRisksFound === undefined
        ? incoming.failOpenRisksFound
        : merged.failOpenRisksFound === true || incoming.failOpenRisksFound === true;
  }
  if (incoming.invariantsPreserved !== undefined) {
    merged.invariantsPreserved =
      merged.invariantsPreserved === undefined
        ? incoming.invariantsPreserved
        : merged.invariantsPreserved && incoming.invariantsPreserved;
  }

  return merged;
}

function normalizeAntiLazinessViolation(value: unknown): AntiLazinessViolation | null {
  const record = asRecord(value);
  if (!record) return null;
  const rawCode = typeof record.code === 'string' ? record.code.trim().toUpperCase() : '';
  if (!antiLazinessViolationCodes.has(rawCode as AntiLazinessViolationCode)) return null;

  const message = typeof record.message === 'string' ? record.message.trim() : '';
  if (!message) return null;

  const path = typeof record.path === 'string' ? record.path.trim() : '';
  return {
    code: rawCode as AntiLazinessViolationCode,
    message,
    ...(path ? { path } : {}),
  };
}

function uniqueBy<T, Key>(items: readonly T[], keyFor: (item: T) => Key): T[] {
  const seen = new Set<Key>();
  const result: T[] = [];
  for (const item of items) {
    const key = keyFor(item);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(item);
  }
  return result;
}

export function extractCriteriaVerdicts(
  evidence?: readonly AuditorEvidenceRecord[] | null,
): CriteriaVerdict[] {
  const verdicts: CriteriaVerdict[] = [];
  for (const record of evidence ?? []) {
    for (const container of collectPayloadContainers(record.payload)) {
      for (const candidate of asArray(container.criteriaVerdicts)) {
        const verdict = normalizeCriteriaVerdict(candidate);
        if (verdict) verdicts.push(verdict);
      }
    }
  }

  return uniqueBy(verdicts, (verdict) => `${verdict.criterion}\u0000${verdict.status}\u0000${verdict.evidence ?? ''}`);
}

export function extractAntiLazinessChecks(
  evidence?: readonly AuditorEvidenceRecord[] | null,
): AntiLazinessChecks | null {
  let checks: AntiLazinessChecks | null = null;
  for (const record of evidence ?? []) {
    for (const container of collectPayloadContainers(record.payload)) {
      checks = mergeAntiLazinessChecks(checks, normalizeAntiLazinessChecks(container.antiLazinessChecks));
    }
  }
  return checks;
}

export function extractAntiLazinessViolations(
  evidence?: readonly AuditorEvidenceRecord[] | null,
): AntiLazinessViolation[] {
  const violations: AntiLazinessViolation[] = [];
  for (const record of evidence ?? []) {
    for (const container of collectPayloadContainers(record.payload)) {
      const antiLaziness = asRecord(container.antiLaziness);
      if (!antiLaziness) continue;
      for (const candidate of asArray(antiLaziness.violations)) {
        const violation = normalizeAntiLazinessViolation(candidate);
        if (violation) violations.push(violation);
      }
    }
  }

  return uniqueBy(
    violations,
    (violation) => `${violation.code}\u0000${violation.path ?? ''}\u0000${violation.message}`,
  );
}

export function extractAuditorView(
  evidence?: readonly AuditorEvidenceRecord[] | null,
): AuditorView {
  return {
    criteriaVerdicts: extractCriteriaVerdicts(evidence),
    antiLazinessChecks: extractAntiLazinessChecks(evidence),
    antiLazinessViolations: extractAntiLazinessViolations(evidence),
  };
}
