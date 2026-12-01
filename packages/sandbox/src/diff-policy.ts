export interface DiffPolicyInput {
  changedFiles: readonly string[];
  immutablePaths?: readonly string[];
  allowedWriteGlobs?: readonly string[];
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

  for (const rawFile of input.changedFiles) {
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
