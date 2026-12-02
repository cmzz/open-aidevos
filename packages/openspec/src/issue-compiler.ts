import crypto from 'node:crypto';
import { lintOpenSpec, type OpenSpecInput, type SpecLintReport } from './index.js';

export interface IssueCompileInput {
  issueNumber: string | number;
  title: string;
  body: string;
  labels?: string[];
  defaultTargetPaths?: string[];
  defaultVerificationCommands?: string[];
}

export interface CompiledOpenSpecDraft {
  changeKey: string;
  idempotencyKey: string;
  files: Record<string, string>;
  spec: OpenSpecInput;
  lint: SpecLintReport;
}

function slugifyTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'issue-change';
}

function canonicalizeChangeKey(issueNumber: string, title: string): string {
  const issueNumberSlug =
    issueNumber
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'item';
  const titleSlug = slugifyTitle(title);
  return `issue-${issueNumberSlug}-${titleSlug}`
    .slice(0, 63)
    .replace(/-+$/, '');
}

function extractBacktickPaths(text: string): string[] {
  const matches = [...text.matchAll(/`([a-zA-Z0-9_./-]+\.[a-zA-Z0-9]+|[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_./*-]+)`/g)]
    .map((m) => m[1]!)
    .filter((p) => !p.startsWith('http'));
  return [...new Set(matches)].slice(0, 20);
}

function extractChecklistLines(text: string): string[] {
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => /^[-*]\s+(\[[ xX]\]\s+)?/.test(l))
    .map((l) => l.replace(/^[-*]\s+(\[[ xX]\]\s+)?/, '').trim())
    .filter(Boolean)
    .slice(0, 12);
}

/**
 * 016 Issue -> OpenSpec Compiler:
 * Deterministically compiles a GitHub/GitLab/Jira issue into a repo-native
 * `openspec/changes/<change-key>/` draft PR file bundle for human review before execution.
 */
export function compileIssueToOpenSpecDraft(input: IssueCompileInput): CompiledOpenSpecDraft {
  const num = String(input.issueNumber).replace(/[^a-zA-Z0-9_-]/g, '');
  const changeKey = canonicalizeChangeKey(num, input.title);
  const idempotencyKey = crypto
    .createHash('sha256')
    .update(`${num}:${input.title}:${input.body}`)
    .digest('hex');

  const extractedPaths = extractBacktickPaths(input.body);
  const targetPaths =
    extractedPaths.length > 0
      ? extractedPaths
      : input.defaultTargetPaths && input.defaultTargetPaths.length > 0
        ? input.defaultTargetPaths
        : ['src/'];

  const extractedCriteria = extractChecklistLines(input.body);
  const acceptanceCriteria =
    extractedCriteria.length > 0
      ? extractedCriteria
      : [`Resolve issue #${num}: ${input.title}`, 'All deterministic offline tests pass cleanly.'];

  const verificationCommands =
    input.defaultVerificationCommands && input.defaultVerificationCommands.length > 0
      ? input.defaultVerificationCommands
      : ['pnpm typecheck', 'pnpm test'];

  const proposalMd = [
    `# Proposal: ${input.title}`,
    '',
    `> Auto-compiled draft from Issue #${num}. Review and merge into Git before dispatching to \`aidevos-open\`.`,
    '',
    '## Why',
    input.body.trim() || `Address issue #${num}: ${input.title}.`,
    '',
    '## Target Paths',
    ...targetPaths.map((p) => `- \`${p}\``),
    '',
    '## Acceptance Criteria',
    ...acceptanceCriteria.map((c) => `- ${c}`),
    '',
    '## Verification Commands',
    ...verificationCommands.map((cmd) => `- \`${cmd}\``),
    '',
  ].join('\n');

  const tasksMd = [
    `# Tasks: ${changeKey}`,
    '',
    ...acceptanceCriteria.map((c) => `- [ ] ${c}`),
    ...verificationCommands.map((cmd) => `- [ ] Verify with \`${cmd}\``),
    '',
  ].join('\n');

  const designMd = [
    `# Design: ${input.title}`,
    '',
    '## Boundaries & Invariants',
    '- Draft compiled from issue tracker; human approval required on this OpenSpec PR before automated coding begins.',
    '- Only files within declared Target Paths may be modified.',
    '',
  ].join('\n');

  const specMd = [
    `# Spec: ${input.title}`,
    '',
    `### Scenario: Issue #${num} resolved`,
    `- WHEN the change \`${changeKey}\` is applied`,
    `- THEN ${acceptanceCriteria[0]}`,
    '',
  ].join('\n');

  const openspecYaml = [
    'schema: spec-driven',
    `source_issue: "${num}"`,
    `draft_digest: "${idempotencyKey.slice(0, 16)}"`,
    '',
  ].join('\n');

  const spec: OpenSpecInput = {
    changeKey,
    title: input.title,
    proposalMarkdown: proposalMd,
    targetPaths,
    acceptanceCriteria,
    verificationCommands,
  };
  const lint = lintOpenSpec(spec);

  const prefix = `openspec/changes/${changeKey}`;
  return {
    changeKey,
    idempotencyKey,
    files: {
      [`${prefix}/.openspec.yaml`]: openspecYaml,
      [`${prefix}/proposal.md`]: proposalMd,
      [`${prefix}/design.md`]: designMd,
      [`${prefix}/tasks.md`]: tasksMd,
      [`${prefix}/specs/${slugifyTitle(input.title)}/spec.md`]: specMd,
    },
    spec,
    lint,
  };
}
