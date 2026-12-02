export interface WorkflowIssueIntakePolicy {
  autoTriageOnOpen: boolean;
  autoOpenSpecPrOnIssueOpen: false;
  allowedTriggerLabels: string[];
  commandPrefix: string;
  trustedVerificationCommandPrefixes: string[];
  tier1TriageTokenCap: number;
  tier2SpecTokenCap: number;
  dailyTriageRunCap: number;
  maxRequestsPerMinute: number;
}

export const DEFAULT_WORKFLOW_ISSUE_INTAKE_POLICY: WorkflowIssueIntakePolicy = Object.freeze({
  autoTriageOnOpen: false,
  autoOpenSpecPrOnIssueOpen: false,
  allowedTriggerLabels: Object.freeze([
    'aidevos/triage',
    'aidevos/spec',
    'aidevos/auto-impl',
  ]) as string[],
  commandPrefix: '/aidevos',
  trustedVerificationCommandPrefixes: Object.freeze(['pnpm']) as string[],
  tier1TriageTokenCap: 12_000,
  tier2SpecTokenCap: 60_000,
  dailyTriageRunCap: 25,
  maxRequestsPerMinute: 30,
});

type ParsedPolicyValue = string | string[];

interface PolicyEntries {
  values: Map<string, ParsedPolicyValue>;
}

function normalizePolicyKey(key: string): string {
  return key.trim().toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function stripScalarQuotes(value: string): string {
  const trimmed = value.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseInlineList(value: string): string[] {
  const trimmed = value.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
    return [];
  }

  const inner = trimmed.slice(1, -1).trim();
  if (inner === '') {
    return [];
  }

  return inner
    .split(',')
    .map(stripScalarQuotes)
    .filter((entry) => entry !== '');
}

function flushPolicyEntry(
  entries: Map<string, ParsedPolicyValue>,
  key: string | undefined,
  scalar: string | undefined,
  list: string[],
): void {
  if (key === undefined) {
    return;
  }
  if (list.length > 0) {
    entries.set(key, [...new Set(list)]);
    return;
  }
  if (scalar !== undefined && scalar !== '') {
    entries.set(key, scalar);
    return;
  }
  entries.set(key, []);
}

function parsePolicyEntries(source: string): PolicyEntries {
  const entries = new Map<string, ParsedPolicyValue>();
  let activeKey: string | undefined;
  let activeScalar: string | undefined;
  let activeList: string[] = [];

  for (const rawLine of source.split(/\r\n|\r|\n/)) {
    const line = rawLine.trim();
    if (line === '' || line.startsWith('#')) {
      continue;
    }

    const keyMatch = line.match(
      /^(?:[-*]\s+)?(?:"([^"]+)"|'([^']+)'|([^:]+))\s*:\s*(.*)$/,
    );
    if (keyMatch) {
      flushPolicyEntry(entries, activeKey, activeScalar, activeList);
      const rawKey = keyMatch[1] ?? keyMatch[2] ?? keyMatch[3] ?? '';
      activeKey = normalizePolicyKey(rawKey);
      const rawValue = keyMatch[4] ?? '';
      activeScalar = rawValue === '' ? undefined : rawValue;
      activeList = rawValue.startsWith('[') ? parseInlineList(rawValue) : [];
      continue;
    }

    const listItem = line.match(/^[-*]\s+(.+)$/);
    if (listItem && activeKey !== undefined && activeScalar === undefined) {
      activeList.push(stripScalarQuotes(listItem[1] ?? ''));
    }
  }

  flushPolicyEntry(entries, activeKey, activeScalar, activeList);
  return { values: entries };
}

function entriesFromObject(value: Record<string, unknown>): PolicyEntries {
  const entries = new Map<string, ParsedPolicyValue>();
  for (const [key, rawValue] of Object.entries(value)) {
    if (Array.isArray(rawValue)) {
      entries.set(
        normalizePolicyKey(key),
        rawValue.map((entry) => String(entry)).filter((entry) => entry !== ''),
      );
      continue;
    }
    if (typeof rawValue === 'string' || typeof rawValue === 'number' || typeof rawValue === 'boolean') {
      entries.set(normalizePolicyKey(key), String(rawValue));
    }
  }
  return { values: entries };
}

function unwrapIssueIntakeObject(value: Record<string, unknown>): Record<string, unknown> {
  for (const key of ['issue_intake', 'issueIntake']) {
    const nested = value[key];
    if (typeof nested === 'object' && nested !== null && !Array.isArray(nested)) {
      return nested as Record<string, unknown>;
    }
  }
  return value;
}

function extractFencedPolicy(markdown: string): string | undefined {
  const fencedBlock = /(^|\n)[ \t]*```([^\n]*)\r?\n([\s\S]*?)\r?\n[ \t]*```/g;
  for (const match of markdown.matchAll(fencedBlock)) {
    const info = (match[2] ?? '').trim().toLowerCase();
    const body = match[3] ?? '';
    if (
      /(^|\s)issue[_ -]?intake(\s|$)/.test(info) ||
      /^\s*["']?issue[_ ]?intake["']?\s*:/im.test(body)
    ) {
      return body;
    }
  }
  return undefined;
}

function isIssueIntakeHeading(line: string): number | undefined {
  const match = line.match(/^(#{2,6})\s+(.+?)\s*$/);
  if (!match) {
    return undefined;
  }
  const heading = (match[2] ?? '')
    .replace(/`/g, '')
    .replace(/[^a-z0-9]+/gi, '')
    .toLowerCase();
  return heading === 'issueintake' || heading === 'issueintakepolicy'
    ? (match[1] ?? '').length
    : undefined;
}

function extractSectionPolicy(markdown: string): string | undefined {
  const lines = markdown.split(/\r\n|\r|\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const headingLevel = isIssueIntakeHeading(lines[index] ?? '');
    if (headingLevel === undefined) {
      continue;
    }

    const sectionLines: string[] = [];
    for (let next = index + 1; next < lines.length; next += 1) {
      const line = lines[next] ?? '';
      const nextHeading = line.match(/^(#{1,6})\s+/);
      if (nextHeading && (nextHeading[1] ?? '').length <= headingLevel) {
        break;
      }
      sectionLines.push(line);
    }
    return sectionLines.join('\n');
  }
  return undefined;
}

function extractPolicySource(markdown: string): string {
  return extractFencedPolicy(markdown) ?? extractSectionPolicy(markdown) ?? '';
}

function firstEntry(
  entries: PolicyEntries,
  ...keys: readonly string[]
): ParsedPolicyValue | undefined {
  for (const key of keys) {
    const value = entries.values.get(normalizePolicyKey(key));
    if (value !== undefined) {
      return value;
    }
  }
  return undefined;
}

function readBoolean(
  entries: PolicyEntries,
  fallback: boolean,
  ...keys: readonly string[]
): boolean {
  const value = firstEntry(entries, ...keys);
  if (typeof value !== 'string') {
    return fallback;
  }
  const normalized = value.trim().toLowerCase();
  if (normalized === 'true') {
    return true;
  }
  if (normalized === 'false') {
    return false;
  }
  return fallback;
}

function readPositiveInteger(
  entries: PolicyEntries,
  fallback: number,
  ...keys: readonly string[]
): number {
  const value = firstEntry(entries, ...keys);
  if (typeof value !== 'string') {
    return fallback;
  }
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function readStringList(
  entries: PolicyEntries,
  fallback: readonly string[],
  ...keys: readonly string[]
): string[] {
  const value = firstEntry(entries, ...keys);
  if (Array.isArray(value)) {
    return [...new Set(value.map((entry) => entry.trim()).filter((entry) => entry !== ''))];
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
      return [...fallback];
    }
    const inline = parseInlineList(value);
    return [...new Set(inline.map((entry) => entry.trim()).filter((entry) => entry !== ''))];
  }
  return [...fallback];
}

function readCommandPrefix(entries: PolicyEntries, fallback: string): string {
  const value = firstEntry(entries, 'commandPrefix', 'command_prefix');
  if (typeof value !== 'string') {
    return fallback;
  }
  const candidate = value.trim().toLowerCase();
  return /^\/[a-z0-9][a-z0-9._:-]*$/.test(candidate) ? candidate : fallback;
}

export function parseWorkflowIssueIntakePolicy(markdown: string): WorkflowIssueIntakePolicy {
  const source = extractPolicySource(markdown);
  let entries: PolicyEntries;
  try {
    const jsonValue: unknown = JSON.parse(source);
    entries =
      typeof jsonValue === 'object' && jsonValue !== null && !Array.isArray(jsonValue)
        ? entriesFromObject(unwrapIssueIntakeObject(jsonValue as Record<string, unknown>))
        : parsePolicyEntries(source);
  } catch {
    entries = parsePolicyEntries(source);
  }

  return {
    autoTriageOnOpen: readBoolean(
      entries,
      DEFAULT_WORKFLOW_ISSUE_INTAKE_POLICY.autoTriageOnOpen,
      'autoTriageOnOpen',
      'auto_triage_on_open',
    ),
    autoOpenSpecPrOnIssueOpen: false,
    allowedTriggerLabels: readStringList(
      entries,
      DEFAULT_WORKFLOW_ISSUE_INTAKE_POLICY.allowedTriggerLabels,
      'allowedTriggerLabels',
      'allowed_trigger_labels',
    ),
    commandPrefix: readCommandPrefix(
      entries,
      DEFAULT_WORKFLOW_ISSUE_INTAKE_POLICY.commandPrefix,
    ),
    trustedVerificationCommandPrefixes: readStringList(
      entries,
      DEFAULT_WORKFLOW_ISSUE_INTAKE_POLICY.trustedVerificationCommandPrefixes,
      'trustedVerificationCommandPrefixes',
      'trusted_verification_command_prefixes',
      'trustedVerificationCommands',
      'verificationCommandPrefixes',
    ),
    tier1TriageTokenCap: readPositiveInteger(
      entries,
      DEFAULT_WORKFLOW_ISSUE_INTAKE_POLICY.tier1TriageTokenCap,
      'tier1TriageTokenCap',
      'tier1_triage_token_cap',
      'tier1TokenCap',
    ),
    tier2SpecTokenCap: readPositiveInteger(
      entries,
      DEFAULT_WORKFLOW_ISSUE_INTAKE_POLICY.tier2SpecTokenCap,
      'tier2SpecTokenCap',
      'tier2_spec_token_cap',
      'tier2TokenCap',
    ),
    dailyTriageRunCap: readPositiveInteger(
      entries,
      DEFAULT_WORKFLOW_ISSUE_INTAKE_POLICY.dailyTriageRunCap,
      'dailyTriageRunCap',
      'daily_triage_run_cap',
      'maxDailyTriageRuns',
    ),
    maxRequestsPerMinute: readPositiveInteger(
      entries,
      DEFAULT_WORKFLOW_ISSUE_INTAKE_POLICY.maxRequestsPerMinute,
      'maxRequestsPerMinute',
      'max_requests_per_minute',
    ),
  };
}
