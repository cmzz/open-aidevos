import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { lintOpenSpec, type OpenSpecInput, type SpecLintReport } from './index.js';

export const MAX_CHANGE_BYTES = 5 * 1024 * 1024; // 5 MiB safety ceiling per change

export interface ScannedSpecFile {
  relativePath: string;
  content: string;
  sizeBytes: number;
}

export interface DiscoveredOpenSpecChange {
  changeKey: string;
  changeDir: string;
  spec: OpenSpecInput;
  lint: SpecLintReport;
  bundleSha: string;
  files: ScannedSpecFile[];
  totalBytes: number;
}

export interface RejectedOpenSpecChange {
  changeKey: string;
  code: 'SYMLINK_ESCAPE_FORBIDDEN' | 'PATH_TRAVERSAL_FORBIDDEN' | 'CHANGE_TOO_LARGE' | 'MISSING_PROPOSAL';
  message: string;
}

export interface RepoSpecScanResult {
  repoRoot: string;
  discovered: DiscoveredOpenSpecChange[];
  rejected: RejectedOpenSpecChange[];
  hasInRepoWorkflowPolicy: boolean;
}

function normalizeText(raw: string): string {
  return raw.replace(/\r\n/g, '\n');
}

function collectFilesSafely(
  baseDir: string,
  currentDir: string,
  out: ScannedSpecFile[],
  state: { totalBytes: number },
): void {
  const entries = fs.readdirSync(currentDir).sort((a, b) => a.localeCompare(b));
  for (const entry of entries) {
    if (entry.includes('..') || entry.includes('\0')) {
      throw Object.assign(new Error(`Invalid path entry: ${entry}`), {
        code: 'PATH_TRAVERSAL_FORBIDDEN',
      });
    }
    const fullPath = path.join(currentDir, entry);
    const stat = fs.lstatSync(fullPath);

    if (stat.isSymbolicLink()) {
      throw Object.assign(
        new Error(`Symlink "${path.relative(baseDir, fullPath)}" is forbidden inside OpenSpec change directories`),
        { code: 'SYMLINK_ESCAPE_FORBIDDEN' },
      );
    }

    if (stat.isDirectory()) {
      collectFilesSafely(baseDir, fullPath, out, state);
      continue;
    }

    if (!stat.isFile()) {
      continue;
    }

    state.totalBytes += stat.size;
    if (state.totalBytes > MAX_CHANGE_BYTES) {
      throw Object.assign(
        new Error(`OpenSpec change exceeds ${MAX_CHANGE_BYTES} bytes limit`),
        { code: 'CHANGE_TOO_LARGE' },
      );
    }

    const relativePath = path.relative(baseDir, fullPath).split(path.sep).join('/');
    const content = normalizeText(fs.readFileSync(fullPath, 'utf8'));
    out.push({ relativePath, content, sizeBytes: stat.size });
  }
}

function extractMarkdownSection(markdown: string, headingPattern: RegExp): string[] {
  const lines = normalizeText(markdown).split('\n');
  const results: string[] = [];
  let active = false;

  for (const line of lines) {
    const headingMatch = line.match(/^#{1,4}\s+(.+)$/);
    if (headingMatch) {
      active = headingPattern.test(headingMatch[1]!.trim());
      continue;
    }
    if (!active) continue;
    const bullet = line.match(/^\s*(?:[-*]|\d+\.)\s+(?:\[[ xX]\]\s+)?(.+)$/);
    if (bullet && bullet[1]) {
      results.push(bullet[1].trim());
    }
  }
  return results;
}

function hasMarkdownSection(markdown: string, headingPattern: RegExp): boolean {
  return normalizeText(markdown).split('\n').some((line) => {
    const headingMatch = line.match(/^#{1,4}\s+(.+)$/);
    return headingMatch ? headingPattern.test(headingMatch[1]!.trim()) : false;
  });
}

function extractBacktickTokens(lines: readonly string[]): string[] {
  const found: string[] = [];
  for (const line of lines) {
    const matches = [...line.matchAll(/`([^`]+)`/g)].map((m) => m[1]!.trim());
    if (matches.length > 0) {
      found.push(...matches);
    } else if (line.trim().length > 0) {
      found.push(line.trim());
    }
  }
  return [...new Set(found)];
}

function extractScenarioCriteria(specFiles: readonly ScannedSpecFile[]): string[] {
  const criteria: string[] = [];
  for (const file of specFiles) {
    if (!file.relativePath.startsWith('specs/') || !file.relativePath.endsWith('.md')) continue;
    const lines = file.content.split('\n');
    for (const line of lines) {
      const m = line.match(/^#{3,4}\s+(?:Requirement|Scenario):\s*(.+)$/);
      if (m && m[1]) {
        criteria.push(m[1].trim());
      }
    }
  }
  return [...new Set(criteria)];
}

const VERIFICATION_COMMAND_PATTERN =
  /^(?:pnpm|npm|yarn|node|vitest|jest|pytest|go test|cargo test|mvn test|gradle test)(?:\s|$)/;

function expandSafeCommandChain(token: string): string[] {
  const commands = token.split(/\s+&&\s+/);
  if (commands.length === 1) {
    return commands;
  }

  const isSafeAtomicChain = commands.every(
    (command) =>
      VERIFICATION_COMMAND_PATTERN.test(command.trim()) &&
      !/[;&|`$><\r\n]/.test(command),
  );
  return isSafeAtomicChain ? commands.map((command) => command.trim()) : [token];
}

function extractCommandsFromTasks(tasksMarkdown: string): string[] {
  const commands: string[] = [];
  const matches = [...tasksMarkdown.matchAll(/`([^`]+)`/g)].map((m) => m[1]!.trim());
  for (const token of matches) {
    if (VERIFICATION_COMMAND_PATTERN.test(token)) {
      commands.push(...expandSafeCommandChain(token));
    }
  }
  return [...new Set(commands)];
}

function extractCommandsFromVerificationSection(lines: readonly string[]): string[] {
  const commands: string[] = [];
  for (const token of extractBacktickTokens(lines)) {
    if (VERIFICATION_COMMAND_PATTERN.test(token)) {
      commands.push(...expandSafeCommandChain(token));
    }
  }
  return [...new Set(commands)];
}

function extractCommandsFromMarkdown(markdown: string): string[] {
  const tokens = [...normalizeText(markdown).matchAll(/`([^`]+)`/g)].map((m) => m[1]!.trim());
  return [
    ...new Set(
      tokens.filter((token) => VERIFICATION_COMMAND_PATTERN.test(token)),
    ),
  ];
}

export function computeBundleShaOverFiles(
  changeKey: string,
  files: readonly ScannedSpecFile[],
): string {
  const sorted = [...files]
    .sort((a, b) => a.relativePath.localeCompare(b.relativePath))
    .map((f) => ({ path: f.relativePath, content: normalizeText(f.content) }));
  return crypto
    .createHash('sha256')
    .update('aidevos-open:spec-bundle:v1\n')
    .update(JSON.stringify({ changeKey, files: sorted }))
    .digest('hex');
}

export function writeContentAddressedSpecBundle(
  objectStoreRoot: string,
  change: DiscoveredOpenSpecChange,
  sourceSha: string,
): { bundleSha: string; bundleUri: string } {
  const dir = path.join(objectStoreRoot, 'specs');
  fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, `${change.bundleSha}.json`);
  if (!fs.existsSync(filePath)) {
    const payload = {
      version: 1,
      changeKey: change.changeKey,
      sourceSha,
      bundleSha: change.bundleSha,
      files: change.files.map((f) => ({ path: f.relativePath, content: f.content })),
    };
    fs.writeFileSync(filePath, JSON.stringify(payload, null, 2), 'utf8');
  }
  return {
    bundleSha: change.bundleSha,
    bundleUri: `file://${filePath}`,
  };
}

export function scanOpenSpecChangesFromDir(repoRoot: string): RepoSpecScanResult {
  const resolvedRoot = path.resolve(repoRoot);
  const changesRoot = path.join(resolvedRoot, 'openspec', 'changes');
  const discovered: DiscoveredOpenSpecChange[] = [];
  const rejected: RejectedOpenSpecChange[] = [];

  const hasInRepoWorkflowPolicy =
    fs.existsSync(path.join(resolvedRoot, '.aidevos', 'workflow.yaml')) ||
    fs.existsSync(path.join(resolvedRoot, 'openspec', 'config.yaml'));

  if (!fs.existsSync(changesRoot)) {
    return { repoRoot: resolvedRoot, discovered, rejected, hasInRepoWorkflowPolicy };
  }

  const changeDirs = fs.readdirSync(changesRoot).sort((a, b) => a.localeCompare(b));
  for (const changeKey of changeDirs) {
    if (changeKey === 'archive' || changeKey.startsWith('.')) {
      continue;
    }
    const changeDir = path.join(changesRoot, changeKey);
    const dirStat = fs.lstatSync(changeDir);
    if (dirStat.isSymbolicLink()) {
      rejected.push({
        changeKey,
        code: 'SYMLINK_ESCAPE_FORBIDDEN',
        message: `Change directory "${changeKey}" must not be a symlink.`,
      });
      continue;
    }
    if (!dirStat.isDirectory()) {
      continue;
    }

    const files: ScannedSpecFile[] = [];
    const state = { totalBytes: 0 };
    try {
      collectFilesSafely(changeDir, changeDir, files, state);
    } catch (err) {
      const code = (err as { code?: RejectedOpenSpecChange['code'] }).code ?? 'PATH_TRAVERSAL_FORBIDDEN';
      rejected.push({
        changeKey,
        code,
        message: err instanceof Error ? err.message : String(err),
      });
      continue;
    }

    const proposal = files.find((f) => f.relativePath === 'proposal.md');
    if (!proposal) {
      rejected.push({
        changeKey,
        code: 'MISSING_PROPOSAL',
        message: `Missing proposal.md in openspec/changes/${changeKey}`,
      });
      continue;
    }

    const tasks = files.find((f) => f.relativePath === 'tasks.md');
    const titleMatch = proposal.content.match(/^#\s+(?:Proposal:\s*)?(.+)$/m);
    const title = titleMatch?.[1]?.trim() || changeKey;

    const rawTargetPaths = extractMarkdownSection(proposal.content, /^(?:scope\s*&\s*)?target paths$/i);
    const targetPaths = extractBacktickTokens(rawTargetPaths);

    const proposalCriteria = extractMarkdownSection(proposal.content, /^acceptance criteria$/i);
    const scenarioCriteria = extractScenarioCriteria(files);
    const acceptanceCriteria = [...new Set([...proposalCriteria, ...scenarioCriteria])];

    const proposalVerificationSection = extractMarkdownSection(
      proposal.content,
      /^verification(?: commands)?$/i,
    );
    const hasProposalVerificationSection = hasMarkdownSection(
      proposal.content,
      /^verification(?: commands)?$/i,
    );
    const proposalCommands = hasProposalVerificationSection
      ? extractCommandsFromVerificationSection(proposalVerificationSection)
      : extractCommandsFromMarkdown(proposal.content);
    const taskCommands = tasks ? extractCommandsFromTasks(tasks.content) : [];
    const verificationCommands = [...new Set([...proposalCommands, ...taskCommands])];

    const spec: OpenSpecInput = {
      changeKey,
      title,
      proposalMarkdown: proposal.content,
      targetPaths,
      acceptanceCriteria,
      verificationCommands,
    };

    const lint = lintOpenSpec(spec);
    const bundleSha = computeBundleShaOverFiles(changeKey, files);

    discovered.push({
      changeKey,
      changeDir,
      spec,
      lint: { ...lint, bundleSha },
      bundleSha,
      files,
      totalBytes: state.totalBytes,
    });
  }

  return {
    repoRoot: resolvedRoot,
    discovered,
    rejected,
    hasInRepoWorkflowPolicy,
  };
}
