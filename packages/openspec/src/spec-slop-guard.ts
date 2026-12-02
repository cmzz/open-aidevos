import fs from 'node:fs';
import path from 'node:path';
import {
  lintOpenSpec,
  validateVerificationCommands,
} from './index.js';
import {
  scanOpenSpecChangesFromDir,
  type DiscoveredOpenSpecChange,
  type RepoSpecScanResult,
} from './repo-scanner.js';

export type SpecSlopProfile = 'bugfix' | 'feature';

export interface SpecSlopGuardInput {
  repoRoot: string;
  reservedChangeKey: string;
  rawDiffZ: string;
  targetPaths: readonly string[];
  proposalMarkdown: string;
  designMarkdown?: string;
  rawIssueBody: string;
  profile: SpecSlopProfile;
  verificationCommands: readonly string[];
  allowedVerificationCommandPrefixes?: readonly string[];
  existingChangeKeys: readonly string[];
  maxTargetPaths?: number;
  specCrossReview?: {
    passed: boolean;
    verdict?: 'approve' | 'request_changes';
    summary?: string;
    blockerReasons?: readonly string[];
    authorModel?: string;
    reviewerModel?: string;
  };
}

export type SpecSlopGateNumber = 1 | 2 | 3 | 4 | 5 | 6 | 7;

export type SpecSlopGateKey =
  | 'spec-only-diff-and-file-mode'
  | 'citation-and-path-grounding'
  | 'anti-parrot-and-root-cause'
  | 'testable-criteria'
  | 'blast-radius-and-dedup'
  | 'invariant-and-command-allowlist'
  | 'spec-cross-review';

export interface SpecSlopViolation {
  gate: SpecSlopGateNumber;
  code: string;
  message: string;
  path?: string;
}

export type SpecSlopGuardViolation = SpecSlopViolation;

export interface SpecSlopGateResult {
  gate: SpecSlopGateNumber;
  key: SpecSlopGateKey;
  passed: boolean;
  violations: SpecSlopViolation[];
}

export interface SpecSlopGuardReport {
  gates: SpecSlopGateResult[];
  passed: boolean;
  violations: SpecSlopViolation[];
}

interface GitRawDiffRecord {
  oldMode: string;
  newMode: string;
  status: string;
  path: string;
  oldPath?: string;
}

interface SpecSlopEvaluationContext {
  change: DiscoveredOpenSpecChange | undefined;
  scanError: string | undefined;
  designMarkdown: string;
}

const GATE_KEYS: readonly SpecSlopGateKey[] = [
  'spec-only-diff-and-file-mode',
  'citation-and-path-grounding',
  'anti-parrot-and-root-cause',
  'testable-criteria',
  'blast-radius-and-dedup',
  'invariant-and-command-allowlist',
];

const DEFAULT_MAX_TARGET_PATHS = 15;
const MAX_UNRELATED_TOP_LEVEL_DIRECTORIES = 5;
const PARROT_SIMILARITY_LIMIT = 0.7;
const NEW_PATH_SUFFIX = /\s*\(new\)\s*$/i;
const CITATION_PATTERN =
  /(?<![A-Za-z0-9_./:\\-])((?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+\.[A-Za-z0-9]+):([1-9]\d*)/g;

function emptyGateResults(): SpecSlopGateResult[] {
  return GATE_KEYS.map((key, index) => ({
    gate: (index + 1) as SpecSlopGateNumber,
    key,
    passed: true,
    violations: [],
  }));
}

function addViolation(
  gates: SpecSlopGateResult[],
  gate: SpecSlopGateNumber,
  code: string,
  message: string,
  filePath?: string,
): void {
  gates[gate - 1]!.passed = false;
  gates[gate - 1]!.violations.push({
    gate,
    code,
    message,
    ...(filePath === undefined ? {} : { path: filePath }),
  });
}

function normalizeRepoPath(rawPath: string): string {
  return rawPath.replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/\/+$/, '');
}

function isSafeRelativePath(rawPath: string): boolean {
  const normalized = normalizeRepoPath(rawPath);
  if (normalized.length === 0 || normalized.includes('\0')) {
    return false;
  }
  if (path.posix.isAbsolute(normalized) || /^[A-Za-z]:\//.test(normalized)) {
    return false;
  }
  return normalized.split('/').every((segment) => segment !== '..' && segment !== '.');
}

function resolveInsideRepo(repoRoot: string, relativePath: string): string {
  const root = path.resolve(repoRoot);
  const resolved = path.resolve(root, normalizeRepoPath(relativePath));
  const rootWithSeparator = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
  if (resolved !== root && !resolved.startsWith(rootWithSeparator)) {
    throw new Error(`Path escapes repoRoot: ${relativePath}`);
  }
  return resolved;
}

function parseGitRawDiffZ(rawDiffZ: string): {
  records: GitRawDiffRecord[];
  malformed: string[];
} {
  const fields = rawDiffZ.split('\0');
  const records: GitRawDiffRecord[] = [];
  const malformed: string[] = [];
  let index = 0;

  while (index < fields.length) {
    const header = fields[index] ?? '';
    if (header === '') {
      index += 1;
      continue;
    }
    index += 1;

    const match = header.match(/^:(\d{6})\s+(\d{6})\s+\S+\s+\S+\s+([A-Z]\d*)$/);
    if (!match) {
      malformed.push(`Malformed git raw diff header "${header}".`);
      break;
    }

    const status = match[3]!;
    const isRenameOrCopy = status.startsWith('R') || status.startsWith('C');
    const firstPath = fields[index];
    const secondPath = isRenameOrCopy ? fields[index + 1] : undefined;
    if (firstPath === undefined || (isRenameOrCopy && secondPath === undefined)) {
      malformed.push(`Git raw diff record "${header}" is missing path fields.`);
      break;
    }
    index += isRenameOrCopy ? 2 : 1;

    records.push({
      oldMode: match[1]!,
      newMode: match[2]!,
      status,
      path: isRenameOrCopy ? secondPath! : firstPath,
      ...(isRenameOrCopy ? { oldPath: firstPath } : {}),
    });
  }

  return { records, malformed };
}

function allowedSpecChangePathRegex(reservedChangeKey: string): RegExp {
  const escapedKey = reservedChangeKey.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(
    `^openspec/changes/${escapedKey}/(?:\\.openspec\\.yaml|proposal\\.md|design\\.md|tasks\\.md|specs/[^/]+/spec\\.md)$`,
  );
}

function evaluateDiffGate(
  input: SpecSlopGuardInput,
  gates: SpecSlopGateResult[],
): void {
  const parsed = parseGitRawDiffZ(input.rawDiffZ);
  for (const message of parsed.malformed) {
    addViolation(gates, 1, 'MALFORMED_RAW_DIFF', message);
  }
  if (parsed.records.length === 0 && parsed.malformed.length === 0) {
    addViolation(
      gates,
      1,
      'EMPTY_RAW_DIFF',
      'rawDiffZ must contain at least one changed OpenSpec file.',
    );
  }

  const allowedPath = allowedSpecChangePathRegex(input.reservedChangeKey);
  for (const record of parsed.records) {
    const paths = record.oldPath === undefined
      ? [record.path]
      : [record.oldPath, record.path];

    for (const changedPath of paths) {
      if (!allowedPath.test(changedPath)) {
        addViolation(
          gates,
          1,
          'OUT_OF_SPEC_CHANGE_SCOPE',
          `Changed path "${changedPath}" is outside the reserved OpenSpec change scope.`,
          changedPath,
        );
      }
    }

    for (const mode of [record.oldMode, record.newMode]) {
      if (mode !== '000000' && mode !== '100644') {
        addViolation(
          gates,
          1,
          'FORBIDDEN_FILE_MODE',
          `Changed path "${record.path}" uses forbidden git file mode ${mode}.`,
          record.path,
        );
      }
    }
    if (record.oldMode === '000000' && record.newMode === '000000') {
      addViolation(
        gates,
        1,
        'INVALID_FILE_MODE_TRANSITION',
        `Changed path "${record.path}" has no valid source or destination mode.`,
        record.path,
      );
    }
  }
}

function declaredTargetPath(rawPath: string): string {
  return rawPath.replace(NEW_PATH_SUFFIX, '').trim();
}

function lineCount(content: string): number {
  return content.length === 0 ? 0 : content.split(/\r\n|\r|\n/).length;
}

function extractCitations(markdown: string): Array<{ path: string; line: number }> {
  const citations: Array<{ path: string; line: number }> = [];
  for (const match of markdown.matchAll(CITATION_PATTERN)) {
    const preceding = markdown.slice(Math.max(0, match.index! - 2), match.index!);
    if (preceding === '//') {
      continue;
    }
    citations.push({
      path: match[1]!,
      line: Number(match[2]!),
    });
  }
  return citations;
}

function evaluateGroundingGate(
  input: SpecSlopGuardInput,
  context: SpecSlopEvaluationContext,
  gates: SpecSlopGateResult[],
): void {
  const seenTargets = new Set<string>();
  for (const rawTargetPath of input.targetPaths) {
    const isNewPath = NEW_PATH_SUFFIX.test(rawTargetPath);
    const targetPath = declaredTargetPath(rawTargetPath);
    if (seenTargets.has(`${isNewPath ? 'new:' : 'existing:'}${targetPath}`)) {
      continue;
    }
    seenTargets.add(`${isNewPath ? 'new:' : 'existing:'}${targetPath}`);

    if (!isSafeRelativePath(targetPath)) {
      addViolation(
        gates,
        2,
        'UNSAFE_TARGET_PATH',
        `Target path "${rawTargetPath}" must be a safe repo-relative path.`,
        targetPath,
      );
      continue;
    }

    try {
      const resolvedTarget = resolveInsideRepo(input.repoRoot, targetPath);
      if (isNewPath) {
        const parentPath = path.dirname(resolvedTarget);
        if (!fs.existsSync(parentPath) || !fs.statSync(parentPath).isDirectory()) {
          addViolation(
            gates,
            2,
            'NEW_TARGET_PARENT_MISSING',
            `New target path "${targetPath}" requires an existing parent directory in repoRoot.`,
            targetPath,
          );
        }
      } else if (!fs.existsSync(resolvedTarget)) {
        addViolation(
          gates,
          2,
          'TARGET_PATH_MISSING',
          `Target path "${targetPath}" does not exist in repoRoot.`,
          targetPath,
        );
      }
    } catch (error) {
      addViolation(
        gates,
        2,
        'TARGET_PATH_UNRESOLVED',
        `Target path "${targetPath}" could not be resolved safely: ${errorMessage(error)}`,
        targetPath,
      );
    }
  }

  const seenCitations = new Set<string>();
  const citations = [
    ...extractCitations(input.proposalMarkdown),
    ...extractCitations(context.designMarkdown),
  ];
  for (const citation of citations) {
    const citationKey = `${citation.path}:${citation.line}`;
    if (seenCitations.has(citationKey)) {
      continue;
    }
    seenCitations.add(citationKey);

    if (!isSafeRelativePath(citation.path)) {
      addViolation(
        gates,
        2,
        'UNSAFE_CITATION_PATH',
        `Citation "${citationKey}" must use a safe repo-relative path.`,
        citation.path,
      );
      continue;
    }

    try {
      const resolvedCitation = resolveInsideRepo(input.repoRoot, citation.path);
      const stat = fs.statSync(resolvedCitation);
      if (!stat.isFile()) {
        addViolation(
          gates,
          2,
          'CITATION_NOT_FILE',
          `Citation "${citationKey}" does not reference a file.`,
          citation.path,
        );
        continue;
      }
      const content = fs.readFileSync(resolvedCitation, 'utf8');
      if (citation.line > lineCount(content)) {
        addViolation(
          gates,
          2,
          'CITATION_LINE_OUT_OF_RANGE',
          `Citation "${citationKey}" exceeds the file's ${lineCount(content)} line(s).`,
          citation.path,
        );
      }
    } catch (error) {
      addViolation(
        gates,
        2,
        'CITATION_PATH_MISSING',
        `Citation "${citationKey}" does not exist in repoRoot: ${errorMessage(error)}`,
        citation.path,
      );
    }
  }
}

function tokenFourGrams(text: string): Set<string> {
  const tokens = text.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [];
  const grams = new Set<string>();
  for (let index = 0; index <= tokens.length - 4; index += 1) {
    grams.add(tokens.slice(index, index + 4).join('\0'));
  }
  return grams;
}

function similarityMetrics(
  proposalMarkdown: string,
  rawIssueBody: string,
): { jaccard: number; overlap: number } {
  const proposalGrams = tokenFourGrams(proposalMarkdown);
  const issueGrams = tokenFourGrams(rawIssueBody);
  if (proposalGrams.size === 0 && issueGrams.size === 0) {
    return { jaccard: 1, overlap: 1 };
  }
  if (proposalGrams.size === 0 || issueGrams.size === 0) {
    return { jaccard: 0, overlap: 0 };
  }

  let intersection = 0;
  for (const gram of proposalGrams) {
    if (issueGrams.has(gram)) {
      intersection += 1;
    }
  }
  const union = proposalGrams.size + issueGrams.size - intersection;
  return {
    jaccard: intersection / union,
    overlap: intersection / Math.min(proposalGrams.size, issueGrams.size),
  };
}

function hasNonEmptySection(markdown: string, heading: string): boolean {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const headingPattern = new RegExp(`^##\\s+${heading}\\s*$`, 'i');
  let active = false;

  for (const line of lines) {
    const currentHeading = line.match(/^(#{1,2})\s+(.+)$/);
    if (currentHeading) {
      if (active) {
        return false;
      }
      active = headingPattern.test(line.trim());
      continue;
    }
    if (active && line.trim().length > 0) {
      return true;
    }
  }
  return false;
}

function evaluateAntiParrotGate(
  input: SpecSlopGuardInput,
  gates: SpecSlopGateResult[],
): void {
  const metrics = similarityMetrics(input.proposalMarkdown, input.rawIssueBody);
  const similarity = Math.max(metrics.jaccard, metrics.overlap);
  if (similarity >= PARROT_SIMILARITY_LIMIT) {
    addViolation(
      gates,
      3,
      'PROPOSAL_PARROTS_ISSUE',
      `Proposal 4-gram similarity is ${similarity.toFixed(3)} (Jaccard ${metrics.jaccard.toFixed(3)}, overlap ${metrics.overlap.toFixed(3)}), which must be below ${PARROT_SIMILARITY_LIMIT.toFixed(2)}.`,
    );
  }

  if (input.profile === 'bugfix') {
    if (!hasNonEmptySection(input.proposalMarkdown, 'Root Cause')) {
      addViolation(
        gates,
        3,
        'MISSING_ROOT_CAUSE',
        'Bugfix profiles require a non-empty "## Root Cause" section.',
      );
    }
  } else if (input.profile === 'feature') {
    if (!hasNonEmptySection(input.proposalMarkdown, 'Architecture Impact')) {
      addViolation(
        gates,
        3,
        'MISSING_ARCHITECTURE_IMPACT',
        'Feature profiles require a non-empty "## Architecture Impact" section.',
      );
    }
  } else {
    addViolation(
      gates,
      3,
      'UNSUPPORTED_PROFILE',
      'profile must be either "bugfix" or "feature".',
    );
  }
}

function scenarioHasWhenAndThen(content: string): boolean {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    if (!/^###\s+Scenario:/i.test(lines[index]!.trim())) {
      continue;
    }

    let hasWhen = false;
    let hasThen = false;
    for (let next = index + 1; next < lines.length; next += 1) {
      const line = lines[next]!;
      if (/^#{1,3}\s+/.test(line)) {
        break;
      }
      const bullet = line.match(/^\s*[-*]\s+(?:\[[ xX]\]\s+)?([A-Za-z]+)\b/);
      if (bullet?.[1]?.toUpperCase() === 'WHEN') {
        hasWhen = true;
      }
      if (bullet?.[1]?.toUpperCase() === 'THEN') {
        hasThen = true;
      }
    }
    if (hasWhen && hasThen) {
      return true;
    }
  }
  return false;
}

function findTautologicalPhrase(text: string): string | null {
  const phrases = ['resolve issue #', 'fix the bug', 'make it work'];
  const normalized = text.toLowerCase();
  return phrases.find((phrase) => normalized.includes(phrase)) ?? null;
}

function evaluateCriteriaGate(
  input: SpecSlopGuardInput,
  context: SpecSlopEvaluationContext,
  gates: SpecSlopGateResult[],
): void {
  if (context.scanError !== undefined) {
    addViolation(gates, 4, 'OPENSPEC_SCAN_FAILED', context.scanError);
    return;
  }
  if (context.change === undefined) {
    addViolation(
      gates,
      4,
      'RESERVED_CHANGE_NOT_DISCOVERED',
      `scanOpenSpecChangesFromDir did not discover reserved change "${input.reservedChangeKey}".`,
    );
    return;
  }

  const lint = lintOpenSpec(context.change.spec);
  if (!lint.ready) {
    addViolation(
      gates,
      4,
      'OPENSPEC_LINT_FAILED',
      `lintOpenSpec rejected "${input.reservedChangeKey}" with ${lint.issues.filter((issue) => issue.severity === 'error').length} error(s).`,
    );
  }

  const specContent = context.change.files
    .filter((file) => file.relativePath.startsWith('specs/') && file.relativePath.endsWith('/spec.md'))
    .map((file) => file.content)
    .join('\n');
  if (!scenarioHasWhenAndThen(specContent)) {
    addViolation(
      gates,
      4,
      'MISSING_TESTABLE_SCENARIO',
      'At least one H3 "### Scenario:" must contain both "- WHEN" and "- THEN" criteria.',
    );
  }

  const allContent = context.change.files.map((file) => file.content).join('\n');
  const filler = findTautologicalPhrase(allContent);
  if (filler !== null) {
    addViolation(
      gates,
      4,
      'TAUTOLOGICAL_CRITERION',
      `OpenSpec contains tautological filler phrase "${filler}".`,
    );
  }
}

function topLevelDirectories(targetPaths: readonly string[]): Set<string> {
  const directories = new Set<string>();
  for (const rawTargetPath of targetPaths) {
    const normalized = normalizeRepoPath(declaredTargetPath(rawTargetPath));
    const separator = normalized.indexOf('/');
    if (separator > 0) {
      directories.add(normalized.slice(0, separator));
    }
  }
  return directories;
}

function evaluateBlastRadiusGate(
  input: SpecSlopGuardInput,
  context: SpecSlopEvaluationContext,
  gates: SpecSlopGateResult[],
): void {
  const maxTargetPaths = input.maxTargetPaths ?? DEFAULT_MAX_TARGET_PATHS;
  if (!Number.isInteger(maxTargetPaths) || maxTargetPaths < 1) {
    addViolation(
      gates,
      5,
      'INVALID_MAX_TARGET_PATHS',
      'maxTargetPaths must be a positive integer.',
    );
  } else if (input.targetPaths.length > maxTargetPaths) {
    addViolation(
      gates,
      5,
      'TARGET_PATH_LIMIT_EXCEEDED',
      `OpenSpec declares ${input.targetPaths.length} target paths, exceeding the limit of ${maxTargetPaths}.`,
    );
  }

  const scannedTargetPaths = context.change?.spec.targetPaths ?? [];
  if (
    scannedTargetPaths.length > input.targetPaths.length &&
    scannedTargetPaths.length > maxTargetPaths
  ) {
    addViolation(
      gates,
      5,
      'SCANNED_TARGET_PATH_LIMIT_EXCEEDED',
      `Scanned OpenSpec declares ${scannedTargetPaths.length} target paths, exceeding the limit of ${maxTargetPaths}.`,
    );
  }

  const topLevel = topLevelDirectories(input.targetPaths);
  if (topLevel.size > MAX_UNRELATED_TOP_LEVEL_DIRECTORIES) {
    addViolation(
      gates,
      5,
      'TOO_MANY_TOP_LEVEL_DIRECTORIES',
      `OpenSpec touches ${topLevel.size} top-level directories, exceeding the limit of ${MAX_UNRELATED_TOP_LEVEL_DIRECTORIES}.`,
    );
  }

  if (input.existingChangeKeys.includes(input.reservedChangeKey)) {
    addViolation(
      gates,
      5,
      'RESERVED_CHANGE_KEY_COLLISION',
      `Reserved change key "${input.reservedChangeKey}" collides with an active change.`,
    );
  }
}

function findForbiddenInvariant(text: string): string | null {
  const commercialTerms = ['pricing page', 'wechat pay'];
  const normalized = text.toLowerCase();
  if (
    commercialTerms.some((term) => normalized.includes(term)) ||
    /(?:^|[^a-z0-9])stripe(?:[^a-z0-9]|$)/i.test(text) ||
    /(?:^|[^a-z0-9])alipay(?:[^a-z0-9]|$)/i.test(text)
  ) {
    return 'commercialization';
  }

  const lines = text.replace(/\r\n/g, '\n').split('\n');
  for (const line of lines) {
    if (
      /\bsandbox(?:es)?\b/i.test(line) &&
      /(?:docker\.sock|DATABASE_URL)/i.test(line)
    ) {
      return line.match(/docker\.sock|DATABASE_URL/i)?.[0] ?? 'sandbox secret';
    }
  }
  return null;
}

function evaluateInvariantGate(
  input: SpecSlopGuardInput,
  context: SpecSlopEvaluationContext,
  gates: SpecSlopGateResult[],
): void {
  const content = context.change === undefined
    ? [input.proposalMarkdown, context.designMarkdown].join('\n')
    : context.change.files.map((file) => file.content).join('\n');
  const forbidden = findForbiddenInvariant(content);
  if (forbidden !== null) {
    addViolation(
      gates,
      6,
      'FORBIDDEN_INVARIANT_TERM',
      `OpenSpec contains forbidden commercialization or sandbox-secret term "${forbidden}".`,
    );
  }

  const commands = [
    ...new Set([
      ...input.verificationCommands,
      ...(context.change?.spec.verificationCommands ?? []),
    ]),
  ];
  const commandValidation = validateVerificationCommands(
    commands,
    input.allowedVerificationCommandPrefixes,
  );
  for (const violation of commandValidation.violations) {
    addViolation(
      gates,
      6,
      'UNTRUSTED_VERIFICATION_COMMAND',
      `Verification command "${violation.command}" is invalid: ${violation.reason}`,
    );
  }
}

function evaluateSpecCrossReviewGate(
  review: NonNullable<SpecSlopGuardInput['specCrossReview']>,
): SpecSlopGateResult {
  const gate: SpecSlopGateResult = {
    gate: 7,
    key: 'spec-cross-review',
    passed: true,
    violations: [],
  };
  const authorModel = review.authorModel?.trim() ?? '';
  const reviewerModel = review.reviewerModel?.trim() ?? '';
  const normalizedAuthorModel = authorModel.toLowerCase();
  const normalizedReviewerModel = reviewerModel.toLowerCase();

  if (
    authorModel.length > 0 &&
    reviewerModel.length > 0 &&
    normalizedAuthorModel === normalizedReviewerModel
  ) {
    gate.passed = false;
    gate.violations.push({
      gate: 7,
      code: 'SPEC_CROSS_REVIEW_SAME_MODEL',
      message:
        `Spec cross-review rejected same-model author/reviewer pairing ` +
        `"${normalizedAuthorModel}".`,
    });
  }

  if (!review.passed || review.verdict === 'request_changes') {
    const reviewDetails: string[] = [];
    const summary = review.summary?.trim();
    const blockerReasons = review.blockerReasons
      ?.map((reason) => reason.trim())
      .filter((reason) => reason.length > 0);

    if (summary) reviewDetails.push(`summary="${summary}"`);
    if (blockerReasons?.length) {
      reviewDetails.push(`blockerReasons=${JSON.stringify(blockerReasons)}`);
    }

    gate.passed = false;
    gate.violations.push({
      gate: 7,
      code: 'SPEC_CROSS_REVIEW_REJECTED',
      message:
        'Spec cross-review rejected the authored OpenSpec' +
        (reviewDetails.length > 0 ? `: ${reviewDetails.join('; ')}` : '.'),
    });
  }

  return gate;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function evaluateContext(input: SpecSlopGuardInput): SpecSlopEvaluationContext {
  let scan: RepoSpecScanResult | undefined;
  let scanError: string | undefined;
  try {
    scan = scanOpenSpecChangesFromDir(input.repoRoot);
  } catch (error) {
    scanError = `Unable to scan OpenSpec changes: ${errorMessage(error)}`;
  }

  const change = scan?.discovered.find(
    (candidate) => candidate.changeKey === input.reservedChangeKey,
  );
  const designFromDisk = change?.files.find(
    (file) => file.relativePath === 'design.md',
  )?.content;

  return {
    change,
    scanError,
    designMarkdown: input.designMarkdown ?? designFromDisk ?? '',
  };
}

export function evaluateSpecSlopGates(
  input: SpecSlopGuardInput,
): SpecSlopGuardReport {
  const gates = emptyGateResults();
  const context = evaluateContext(input);

  evaluateDiffGate(input, gates);
  evaluateGroundingGate(input, context, gates);
  evaluateAntiParrotGate(input, gates);
  evaluateCriteriaGate(input, context, gates);
  evaluateBlastRadiusGate(input, context, gates);
  evaluateInvariantGate(input, context, gates);
  if (input.specCrossReview !== undefined) {
    gates.push(evaluateSpecCrossReviewGate(input.specCrossReview));
  }

  return {
    gates,
    passed: gates.every((gate) => gate.passed),
    violations: gates.flatMap((gate) => gate.violations),
  };
}
