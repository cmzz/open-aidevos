import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface CandidateBundleArtifact {
  headSha: string;
  baseSha: string;
  changedFiles: string[];
  bundlePath: string;
  bundleDigest: string;
}

const TEMP_JUNK_PATHS = ['.aidevos', 'TASK.md', '.aidevos-open'];

function runGit(cwd: string, args: string[]): string {
  return execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

/**
 * Exports a clean, immutable Git candidate bundle from a worktree, rejecting empty diffs
 * and stripping temporary agent scratch artifacts before bundling.
 */
export function exportCleanCandidateBundle(input: {
  workdir: string;
  baseSha: string;
  outputBundlePath: string;
}): CandidateBundleArtifact {
  for (const junk of TEMP_JUNK_PATHS) {
    const full = path.join(input.workdir, junk);
    if (fs.existsSync(full)) {
      fs.rmSync(full, { recursive: true, force: true });
    }
  }

  const headSha = runGit(input.workdir, ['rev-parse', 'HEAD']);
  if (headSha === input.baseSha) {
    throw new Error('Candidate commit matches baseSha; empty candidate diff rejected fail-closed.');
  }

  const changedRaw = runGit(input.workdir, [
    'diff',
    '--name-only',
    `${input.baseSha}..${headSha}`,
  ]);
  const changedFiles = changedRaw
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);

  if (changedFiles.length === 0) {
    throw new Error('Candidate commit has zero changed files; rejected fail-closed.');
  }

  fs.mkdirSync(path.dirname(input.outputBundlePath), { recursive: true });
  runGit(input.workdir, ['bundle', 'create', input.outputBundlePath, `${input.baseSha}..${headSha}`, 'HEAD']);

  const bundleBytes = fs.readFileSync(input.outputBundlePath);
  const bundleDigest = crypto.createHash('sha256').update(bundleBytes).digest('hex');

  return {
    headSha,
    baseSha: input.baseSha,
    changedFiles,
    bundlePath: input.outputBundlePath,
    bundleDigest,
  };
}
