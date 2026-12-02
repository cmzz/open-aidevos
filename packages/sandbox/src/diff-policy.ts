export interface DiffPolicyInput {
  changedFiles: readonly string[];
  immutablePaths?: readonly string[];
  allowedWriteGlobs?: readonly string[];
  rawDiffZ?: string;
  forbidExecutables?: boolean;
}

export interface GitRawDiffRecord {
  oldMode: string;
  newMode: string;
  status: string;
  path: string;
  oldPath?: string;
}

export interface DiffPolicyViolation {
  file: string;
  code: 'CBSE_FORBIDDEN_PATH' | 'IMMUTABLE_PATH_TAMPER' | 'OUT_OF_ALLOWED_WRITE_SCOPE';
  message: string;
}

export interface DiffPolicyResult {
  allowed: boolean;
  violations: DiffPolicyViolation[];
}

export type CodeAntiLazinessViolationCode =
  | 'MISSING_TARGET_PATH'
  | 'MISSING_TEST_DELTA'
  | 'EMPTY_CANDIDATE_DIFF';

export interface CodeAntiLazinessInput {
  changedFiles: readonly string[];
  declaredTargetPaths?: readonly string[];
  enforceTargetPathCoverage?: boolean;
  requireTestsForSourceChanges?: boolean;
}

export interface CodeAntiLazinessViolation {
  code: CodeAntiLazinessViolationCode;
  message: string;
  path?: string;
}

export interface CodeAntiLazinessResult {
  allowed: boolean;
  violations: CodeAntiLazinessViolation[];
}

export function parseGitRawDiffZ(rawOutput: string): GitRawDiffRecord[] {
  const fields = rawOutput.split('\0');
  const records: GitRawDiffRecord[] = [];
  let i = 0;
  while (i < fields.length) {
    const header = fields[i++]; if (!header) continue;
    const match = header.match(/^:(\d{6})\s+(\d{6})\s+\S+\s+\S+\s+(\S+)$/); if (!match) continue;
    const firstPath = fields[i++] ?? ''; const status = match[3]!; const rename = status[0] === 'R' || status[0] === 'C';
    const destination = rename ? fields[i++] ?? '' : firstPath;
    records.push({ oldMode: match[1]!, newMode: match[2]!, status, path: destination, ...(rename ? { oldPath: firstPath } : {}) });
  }
  return records;
}

export function evaluateRawDiffPolicy(
  input: Omit<DiffPolicyInput, 'changedFiles' | 'rawDiffZ'> & { rawDiffZ: string },
): DiffPolicyResult {
  return evaluateDiffPolicy({ ...input, changedFiles: [], rawDiffZ: input.rawDiffZ });
}

function globToRegex(glob: string): RegExp {
  const normalized = glob.replace(/^\/+/, '');
  let out = '^';
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i]!;
    if (ch === '*' && normalized[i + 1] === '*') {
      if (normalized[i + 2] === '/') {
        out += '(?:.*/)?';
        i += 2;
      } else {
        out += '.*';
        i += 1;
      }
    } else if (ch === '*') {
      out += '[^/]*';
    } else if (ch === '?') {
      out += '[^/]';
    } else if (/[.+^${}()|[\]\\]/.test(ch)) {
      out += `\\${ch}`;
    } else {
      out += ch;
    }
  }
  out += '$';
  return new RegExp(out);
}

function matchesAny(file: string, patterns: readonly string[]): boolean {
  return patterns.some((p) => globToRegex(p).test(file));
}

function normalizeRepoPath(rawPath: string): string {
  return rawPath
    .trim()
    .replace(/\\/g, '/')
    .replace(/\s*\(new\)\s*$/i, '')
    .replace(/^\/+/, '')
    .replace(/^\.\//, '')
    .replace(/\/{2,}/g, '/');
}

function isTestFile(file: string): boolean {
  const normalized = normalizeRepoPath(file);
  return (
    /(^|\/)__tests__(\/|$)/.test(normalized) ||
    normalized.startsWith('tests/') ||
    /\.test\.[^/]+$/.test(normalized) ||
    /\.spec\.[^/]+$/.test(normalized) ||
    /_test\.[^/]+$/.test(normalized)
  );
}

function isProductionSourceFile(file: string): boolean {
  const normalized = normalizeRepoPath(file);
  if (normalized.startsWith('openspec/') || normalized.startsWith('docs/')) return false;
  if (isTestFile(normalized) || /\.d\.ts$/.test(normalized)) return false;
  return /\.(?:ts|tsx|js|mjs|cjs|py|go|rs)$/.test(normalized);
}

function matchesTargetPath(file: string, targetPath: string): boolean {
  const normalizedTarget = normalizeRepoPath(targetPath);
  if (normalizedTarget.length === 0) return false;
  if (normalizedTarget.endsWith('/')) {
    if (normalizedTarget.includes('*')) {
      return globToRegex(`${normalizedTarget}**`).test(file);
    }
    return file === normalizedTarget.slice(0, -1) || file.startsWith(normalizedTarget);
  }
  if (normalizedTarget.includes('*') || normalizedTarget.includes('?')) {
    return globToRegex(normalizedTarget).test(file);
  }
  return file === normalizedTarget;
}

export function evaluateCodeAntiLaziness(
  input: CodeAntiLazinessInput,
): CodeAntiLazinessResult {
  const changedFiles = [...new Set(input.changedFiles.map(normalizeRepoPath).filter(Boolean))];
  const declaredTargetPaths = [
    ...new Set((input.declaredTargetPaths ?? []).map(normalizeRepoPath).filter(Boolean)),
  ];
  const enforceTargetPathCoverage =
    input.enforceTargetPathCoverage ?? declaredTargetPaths.length > 0;
  const requireTestsForSourceChanges = input.requireTestsForSourceChanges !== false;
  const violations: CodeAntiLazinessViolation[] = [];

  if (enforceTargetPathCoverage) {
    for (const targetPath of declaredTargetPaths) {
      if (!changedFiles.some((file) => matchesTargetPath(file, targetPath))) {
        violations.push({
          code: 'MISSING_TARGET_PATH',
          path: targetPath,
          message: `Declared target path "${targetPath}" has no changed file.`,
        });
      }
    }
  }

  const productionSourceFiles = changedFiles.filter(isProductionSourceFile);
  const testFiles = changedFiles.filter(isTestFile);
  if (
    requireTestsForSourceChanges &&
    changedFiles.length > 0 &&
    productionSourceFiles.length > 0 &&
    testFiles.length === 0
  ) {
    violations.push({
      code: 'MISSING_TEST_DELTA',
      path: productionSourceFiles[0],
      message:
        `Production source changed without a test-file delta: ${productionSourceFiles.join(', ')}. ` +
        'Add or update at least one test file.',
    });
  }

  if (changedFiles.length === 0) {
    violations.push({
      code: 'EMPTY_CANDIDATE_DIFF',
      message: 'Candidate diff is empty; implementation changes are required.',
    });
  }

  return {
    allowed: violations.length === 0,
    violations,
  };
}

const ALWAYS_FORBIDDEN_CBSE_PATTERNS = [
  '.git/**',
  '**/.git/**',
  '.gitmodules',
  '.husky/**',
  '.vscode/tasks.json',
];

/**
 * Anti-Reward-Hacking & Configuration-Based Sandbox Escape (CBSE) guard.
 * Evaluates changed file paths before verification exit codes are trusted.
 */
export function evaluateDiffPolicy(input: DiffPolicyInput): DiffPolicyResult {
  const violations: DiffPolicyViolation[] = [];
  const immutable = input.immutablePaths ?? [];
  const allowedGlobs = input.allowedWriteGlobs ?? [];

  const files = [...input.changedFiles];
  for (const record of input.rawDiffZ ? parseGitRawDiffZ(input.rawDiffZ) : []) {
    files.push(record.path); if (record.oldPath) files.push(record.oldPath);
    const forbiddenMode = record.oldMode === '120000' || record.newMode === '120000' || record.oldMode === '160000' || record.newMode === '160000' || (input.forbidExecutables === true && (record.oldMode === '100755' || record.newMode === '100755'));
    if (forbiddenMode) violations.push({ file: record.path, code: 'CBSE_FORBIDDEN_PATH', message: `Git tree mode change for "${record.path}" is forbidden.` });
  }
  for (const rawFile of files) {
    const file = rawFile.replace(/^\/+/, '').replace(/\\/g, '/');

    if (matchesAny(file, ALWAYS_FORBIDDEN_CBSE_PATTERNS)) {
      violations.push({
        file,
        code: 'CBSE_FORBIDDEN_PATH',
        message: `Modifying "${file}" is forbidden (CBSE / Git hook escape defense).`,
      });
      continue;
    }

    if (immutable.length > 0 && matchesAny(file, immutable)) {
      violations.push({
        file,
        code: 'IMMUTABLE_PATH_TAMPER',
        message: `Candidate modified protected immutable path "${file}".`,
      });
    }

    if (allowedGlobs.length > 0 && !matchesAny(file, allowedGlobs)) {
      violations.push({
        file,
        code: 'OUT_OF_ALLOWED_WRITE_SCOPE',
        message: `Candidate modified "${file}" outside allowedWriteGlobs.`,
      });
    }
  }

  return {
    allowed: violations.length === 0,
    violations,
  };
}
