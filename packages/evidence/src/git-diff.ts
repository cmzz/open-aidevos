import { execFileSync } from 'node:child_process';
import { computeCanonicalDiffSha } from './index.js';

export interface DiffLine {
  kind: 'context' | 'add' | 'del';
  content: string;
}

export interface DiffHunk {
  header: string;
  lines: DiffLine[];
}

export interface ParsedDiffFile {
  oldPath: string;
  newPath: string;
  additions: number;
  deletions: number;
  hunks: DiffHunk[];
}

export function extractCanonicalGitDiff(input: {
  workdir: string;
  baseSha: string;
  headSha: string;
}): { binaryDiff: Buffer; unifiedDiff: string; diffSha: string } {
  const binaryDiff = execFileSync(
    'git',
    [
      '-c',
      'core.hooksPath=/dev/null',
      'diff',
      '--no-ext-diff',
      '--binary',
      '--no-textconv',
      `${input.baseSha}..${input.headSha}`,
    ],
    { cwd: input.workdir, stdio: ['ignore', 'pipe', 'pipe'] },
  );

  const unifiedDiff = execFileSync(
    'git',
    [
      '-c',
      'core.hooksPath=/dev/null',
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '--unified=3',
      `${input.baseSha}..${input.headSha}`,
    ],
    { cwd: input.workdir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  );

  return {
    binaryDiff,
    unifiedDiff,
    diffSha: computeCanonicalDiffSha(binaryDiff),
  };
}

export function parseUnifiedDiff(unifiedDiff: string): ParsedDiffFile[] {
  const files: ParsedDiffFile[] = [];
  const lines = unifiedDiff.replace(/\r\n/g, '\n').split('\n');
  let currentFile: ParsedDiffFile | null = null;
  let currentHunk: DiffHunk | null = null;

  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      const m = line.match(/^diff --git a\/(.+?) b\/(.+)$/);
      currentFile = {
        oldPath: m?.[1] ?? 'unknown',
        newPath: m?.[2] ?? 'unknown',
        additions: 0,
        deletions: 0,
        hunks: [],
      };
      files.push(currentFile);
      currentHunk = null;
      continue;
    }
    if (!currentFile) continue;

    if (line.startsWith('@@ ')) {
      currentHunk = { header: line, lines: [] };
      currentFile.hunks.push(currentHunk);
      continue;
    }
    if (!currentHunk) continue;

    if (line.startsWith('+') && !line.startsWith('+++')) {
      currentFile.additions += 1;
      currentHunk.lines.push({ kind: 'add', content: line.slice(1) });
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      currentFile.deletions += 1;
      currentHunk.lines.push({ kind: 'del', content: line.slice(1) });
    } else if (line.startsWith(' ')) {
      currentHunk.lines.push({ kind: 'context', content: line.slice(1) });
    }
  }

  return files;
}
