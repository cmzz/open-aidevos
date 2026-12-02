export interface EvidenceItem {
  kind?: string;
  slot?: string;
  payload?: unknown;
}

export interface InvestigationSummary {
  classification: string;
  confidence: string;
  citations: string[];
  questions: string[];
}

const intakePhaseLabels: Record<string, string> = {
  triage_queued: 'Triage Queued',
  investigating: 'Investigating',
  awaiting_clarification: 'Awaiting Clarification',
  spec_authoring: 'Spec Authoring',
  spec_pr_open: 'Spec PR Open',
  superseding: 'Superseding',
  spec_merged: 'Spec Merged',
  impl_dispatched: 'Impl Dispatched',
  closed: 'Closed',
};

export function formatIntakePhaseLabel(phase: string): string {
  const normalizedPhase = phase.trim();
  const knownLabel = intakePhaseLabels[normalizedPhase];
  if (knownLabel) return knownLabel;
  if (!normalizedPhase) return 'Unknown Phase';

  const humanizedPhase = normalizedPhase.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  return humanizedPhase.charAt(0).toUpperCase() + humanizedPhase.slice(1);
}

export function badgeClassForIntakePhase(phase: string): string {
  const normalizedPhase = phase.trim();

  if (normalizedPhase === 'investigating' || normalizedPhase === 'spec_authoring') {
    return 'badge live-stage';
  }
  if (
    normalizedPhase === 'triage_queued' ||
    normalizedPhase === 'awaiting_clarification' ||
    normalizedPhase === 'superseding'
  ) {
    return 'badge warn';
  }
  if (
    normalizedPhase === 'spec_pr_open' ||
    normalizedPhase === 'spec_merged' ||
    normalizedPhase === 'impl_dispatched'
  ) {
    return 'badge ok';
  }
  return 'badge';
}

export function formatRunKindBadge(runKind?: string): 'SPEC' | 'IMPL' {
  const normalizedRunKind = runKind?.trim().toLowerCase().replace(/[\s-]+/g, '_');
  return normalizedRunKind === 'spec' || normalizedRunKind === 'spec_authoring' ? 'SPEC' : 'IMPL';
}

export function formatIssueSourceBadge(sourceKind?: string): 'FORGE' | 'JIRA' | 'LINEAR' {
  const normalizedSourceKind = sourceKind?.trim().toLowerCase().replace(/[\s_-]+/g, '_');
  if (normalizedSourceKind === 'jira') return 'JIRA';
  if (normalizedSourceKind === 'linear') return 'LINEAR';
  return 'FORGE';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseRecord(value: unknown): Record<string, unknown> | null {
  if (isRecord(value)) return value;
  if (typeof value !== 'string') return null;

  try {
    const parsed: unknown = JSON.parse(value);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function collectReportRecords(value: unknown): Record<string, unknown>[] {
  const records: Record<string, unknown>[] = [];
  const visited = new Set<object>();
  const nestedKeys = [
    'report',
    'triageReport',
    'investigationReport',
    'investigation',
    'triage',
    'result',
    'output',
    'data',
    'logs',
    'content',
    'text',
    'message',
  ];

  function visit(candidate: unknown, depth: number): void {
    if (depth > 4) return;
    const record = parseRecord(candidate);
    if (!record || visited.has(record)) return;

    visited.add(record);
    records.push(record);
    for (const key of nestedKeys) {
      visit(record[key], depth + 1);
    }
  }

  visit(value, 0);
  return records;
}

function readNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim();
  return normalized.length > 0 ? normalized : null;
}

function normalizeCitation(value: unknown): string | null {
  const citationText = readNonEmptyString(value);
  if (citationText) return citationText;

  const citation = parseRecord(value);
  if (!citation) return null;

  const path = readNonEmptyString(citation.path) ?? readNonEmptyString(citation.file);
  if (!path) return null;

  const line = typeof citation.line === 'number' ? citation.line : Number(citation.line);
  return Number.isFinite(line) ? `${path}:${line}` : path;
}

function normalizeList(value: unknown, normalizeItem: (item: unknown) => string | null): string[] {
  const values = Array.isArray(value) ? value : [value];
  const normalized: string[] = [];

  for (const item of values) {
    const normalizedItem = normalizeItem(item);
    if (normalizedItem && !normalized.includes(normalizedItem)) {
      normalized.push(normalizedItem);
    }
  }
  return normalized;
}

export function extractDecomposedChangeKeys(metadata?: Record<string, unknown>): string[] {
  const changeKeys = metadata?.decomposedChangeKeys;
  if (!Array.isArray(changeKeys)) return [];
  return normalizeList(changeKeys, readNonEmptyString);
}

function normalizeSpecRevisionGeneration(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) return null;
  return value;
}

export function extractSpecRevisionGeneration(metadata?: Record<string, unknown>): number | null {
  return (
    normalizeSpecRevisionGeneration(metadata?.nextGeneration) ??
    normalizeSpecRevisionGeneration(metadata?.specGeneration)
  );
}

export function extractInvestigationSummary(evidence: readonly EvidenceItem[]): InvestigationSummary | null {
  const investigationLog = evidence.find((item) => {
    const kind = item.kind?.trim().toLowerCase();
    const slot = item.slot?.trim().toLowerCase() ?? '';
    return kind === 'log' && /(investigat|triage)/.test(slot);
  });
  if (!investigationLog) return null;

  for (const report of collectReportRecords(investigationLog.payload)) {
    const classification = readNonEmptyString(report.classification);
    const confidence = readNonEmptyString(report.confidence);
    if (!classification || !confidence) continue;

    const citationSource = report.citations ?? report.codebaseCitations ?? report.groundedCitations;
    const questionSource = report.clarifyingQuestions ?? report.questions;
    return {
      classification,
      confidence,
      citations: normalizeList(citationSource, normalizeCitation),
      questions: normalizeList(questionSource, readNonEmptyString),
    };
  }

  return null;
}
