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
