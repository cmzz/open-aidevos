import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  CoderBackendName,
  ForgeKind,
  RegistryRef,
  SandboxProvider,
} from '@aidevos-open/contracts';
import {
  buildFreshContextCliPlan,
  evaluateCrossModelGate,
  parseCrossModelReview,
} from '@aidevos-open/coder';
import {
  createObjectStoreFromEnv,
  extractCanonicalGitDiff,
  type ObjectStore,
  type StoredObjectRef,
} from '@aidevos-open/evidence';
import { buildGatewayRuntimeEnv } from '@aidevos-open/llm-gateway';
import { DEFAULT_HEARTBEAT_SECONDS, DEFAULT_LEASE_SECONDS } from '@aidevos-open/orchestration';
import {
  DockerSandboxProvider,
  evaluateCodeAntiLaziness,
  evaluateDiffPolicy,
  GATEWAY_MANAGED_API_KEY_SENTINEL,
  K8sHttpApiTransport,
  KubernetesJobSandboxProvider,
  reapOrphanSandboxes,
} from '@aidevos-open/sandbox';
import { exportCleanCandidateBundle } from './git-mirror.js';
import {
  buildAuthorSpecMissionPrompt as buildBaseAuthorSpecMissionPrompt,
  buildInvestigateMissionPrompt,
  buildSpecCrossReviewPrompt,
  executeLintSpecVerification,
  evaluateReproProbeResult,
  parseTargetPathsFromProposal,
  parseSpecCrossReviewOutput,
  parseTriageReportOutput,
  rawIssueBodyFromInput,
  resolveSpecSlopProfile,
  stageIssueSnapshot,
  type AuthorSpecMissionInput,
  type RoleFailureFeedback,
  type SpecSlopProfile,
  type WorkerIssueRole,
} from './issue-roles.js';
import {
  buildSpecAuditorMissionPrompt,
  formatSpecAuditorFeedback,
  resolveReviewerModel,
} from './spec-auditor.js';

export {
  buildInvestigateMissionPrompt,
  buildSpecCrossReviewPrompt,
  executeLintSpecVerification,
  evaluateReproProbeResult,
  parseSpecCrossReviewOutput,
  parseTriageReportOutput,
  parseTargetPathsFromProposal,
  rawIssueBodyFromInput,
  resolveSpecSlopProfile,
  stageIssueSnapshot,
  type ExecuteLintSpecVerificationInput,
  type LintSpecVerificationReport,
  type ReproProbeEvaluation,
  type SpecCrossReviewOutput,
  type SpecCrossReviewPromptInput,
  type SpecSlopGateResult,
  type SpecSlopGuardReport,
  type SpecSlopViolation,
} from './issue-roles.js';

export interface WorkerRuntimeConfig {
  workerId: string;
  controlPlaneUrl: string;
  workerAuthToken?: string;
  objectStoreRoot: string;
  mirrorRoot?: string;
  workspaceRoot?: string;
  sandboxProviderKind?: 'docker' | 'kubernetes' | 'kata';
  sandboxImage: string;
  llmGatewayEndpoint?: string;
  concurrency: number;
  leaseSeconds: number;
  heartbeatSeconds: number;
  pollIntervalMs: number;
}

export interface FailureFeedbackComment {
  filePath: string;
  lineNumber: number;
  body: string;
}

export interface FailureFeedback extends RoleFailureFeedback {
  summary?: string;
  comments?: FailureFeedbackComment[];
}

export type PreviousFailureFeedback = FailureFeedback;
export type SpecAuthoringMissionInput = Omit<
  AuthorSpecMissionInput,
  'previousFailureFeedback'
> & {
  previousFailureFeedback?: PreviousFailureFeedback[];
};

export type ManagedBareMirrorSync = (input: {
  mirrorRoot: string;
  forgeKind: ForgeKind;
  forgeInstance: string;
  forgeRepoId: string;
  defaultBranch?: string;
  token?: string;
  remoteUrlOverride?: string;
}) => {
  mirrorDir: string;
  remoteUrl: string;
  headSha: string;
};

export interface WorkerObjectStoreConfig {
  objectStoreRoot: string;
}

export interface AgentTokenUsage {
  totalTokens?: number;
  inputTokens?: number;
  outputTokens?: number;
}

function parseTokenCount(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
  }
  if (typeof value === 'string' && /^\d[\d,]*$/.test(value.trim())) {
    const parsed = Number(value.trim().replace(/,/g, ''));
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined;
  }
  return undefined;
}

function recordTokenUsage(
  target: AgentTokenUsage,
  values: Record<string, unknown>,
): void {
  const totalTokens = parseTokenCount(values.totalTokens ?? values.total_tokens);
  const inputTokens = parseTokenCount(
    values.inputTokens ??
      values.input_tokens ??
      values.promptTokens ??
      values.prompt_tokens,
  );
  const outputTokens = parseTokenCount(
    values.outputTokens ??
      values.output_tokens ??
      values.completionTokens ??
      values.completion_tokens,
  );
  if (totalTokens !== undefined) target.totalTokens = totalTokens;
  if (inputTokens !== undefined) target.inputTokens = inputTokens;
  if (outputTokens !== undefined) target.outputTokens = outputTokens;
}

export function extractAgentTokenUsage(
  stdout = '',
  stderr = '',
): AgentTokenUsage | undefined {
  const usage: AgentTokenUsage = {};
  const visit = (value: unknown, tokenContext = false, depth = 0): void => {
    if (depth > 8 || value === null || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      for (const entry of value) visit(entry, tokenContext, depth + 1);
      return;
    }

    const record = value as Record<string, unknown>;
    const hasTokenFields = [
      'totalTokens',
      'total_tokens',
      'inputTokens',
      'input_tokens',
      'promptTokens',
      'prompt_tokens',
      'outputTokens',
      'output_tokens',
      'completionTokens',
      'completion_tokens',
    ].some((key) => key in record);
    if (tokenContext || hasTokenFields) recordTokenUsage(usage, record);
    for (const [key, nested] of Object.entries(record)) {
      const nestedTokenContext =
        tokenContext ||
        ['usage', 'tokenUsage', 'token_usage', 'tokens'].includes(key.toLowerCase());
      visit(nested, nestedTokenContext, depth + 1);
    }
  };

  for (const source of [stdout, stderr]) {
    const trimmed = source.trim();
    if (!trimmed) continue;
    try {
      visit(JSON.parse(trimmed));
    } catch {
      for (const line of trimmed.split('\n')) {
        const rawLine = line.trim();
        const candidate = rawLine.startsWith('{') || rawLine.startsWith('[')
          ? rawLine
          : rawLine.replace(/^[^[{]*([{[].*[}\]])\s*$/, '$1');
        const isJsonLine = rawLine.startsWith('{') || rawLine.startsWith('[');
        if (!candidate || (!isJsonLine && candidate === rawLine)) {
          continue;
        }
        try {
          visit(JSON.parse(candidate));
        } catch {
          // Continue to CLI summary parsing.
        }
      }
    }

    for (const line of trimmed.split('\n')) {
      const normalized = line.toLowerCase().replace(/,/g, '');
      const looksLikeTokenSummary =
        /token|usage|prompt|input|output|completion/.test(normalized) ||
        /\d+\s+(?:in|out)\b/.test(normalized);
      if (!looksLikeTokenSummary) continue;
      const totalMatch =
        /(?:totaltokens|total_tokens|total tokens|tokens total|total)\s*[:=]?\s*(\d+)/i.exec(normalized) ??
        /^tokens\s*[:=]?\s*(\d+)$/i.exec(normalized) ??
        /(\d+)\s*total(?:\s+tokens)?/i.exec(normalized);
      const inputMatch =
        /(?:inputtokens|input_tokens|prompttokens|prompt_tokens|input tokens|prompt tokens|input|prompt)\s*[:=]?\s*(\d+)/i.exec(normalized) ??
        /(\d+)\s*(?:input|prompt)(?:\s+tokens)?/i.exec(normalized);
      const outputMatch =
        /(?:outputtokens|output_tokens|completiontokens|completion_tokens|output tokens|completion tokens|output|completion)\s*[:=]?\s*(\d+)/i.exec(normalized) ??
        /(\d+)\s*(?:output|completion)(?:\s+tokens)?/i.exec(normalized);
      recordTokenUsage(usage, {
        totalTokens: totalMatch?.[1],
        inputTokens: inputMatch?.[1],
        outputTokens: outputMatch?.[1],
      });
    }
  }

  return Object.keys(usage).length > 0 ? usage : undefined;
}

export function parseHydrateRegistries(
  configured = process.env.HYDRATE_REGISTRIES,
): RegistryRef[] {
  return (configured ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const match = /^(npm|pypi|maven|go|cargo)\s*[=:]\s*(.+)$/i.exec(entry);
      const ecosystem = (match?.[1]?.toLowerCase() ?? 'npm') as RegistryRef['ecosystem'];
      const url = (match?.[2] ?? entry).trim();
      try {
        const parsed = new URL(url);
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
          throw new Error('unsupported protocol');
        }
      } catch {
        throw new Error(`Invalid HYDRATE_REGISTRIES entry: ${entry}`);
      }
      return { ecosystem, url };
    });
}

export interface WorkerSourceRepoInput {
  project: {
    forgeKind?: string;
    forgeInstance?: string;
    forgeRepoId?: string;
    localRepoPath?: string;
  } | null;
  mirrorRoot?: string;
  defaultBranch?: string;
  token?: string;
  remoteUrlOverride?: string;
  syncManagedBareMirror?: ManagedBareMirrorSync;
  baseCommit?: string;
}

export function createWorkerObjectStore(
  config: WorkerObjectStoreConfig,
  env: NodeJS.ProcessEnv = process.env,
): ObjectStore {
  return createObjectStoreFromEnv(config.objectStoreRoot, env);
}

export interface CandidateBundleLeaseScope {
  orgId: string;
  taskId: string;
  leaseEpoch: number;
}

export async function uploadCandidateBundle(
  store: ObjectStore,
  runId: string,
  generation: number,
  bundlePath: string,
  leaseScope?: CandidateBundleLeaseScope,
): Promise<StoredObjectRef> {
  if (!runId.trim()) {
    throw new Error('Candidate bundle upload requires runId');
  }
  if (!Number.isInteger(generation) || generation < 1) {
    throw new Error('Candidate bundle upload requires a positive integer generation');
  }

  const bundleBytes = fs.readFileSync(bundlePath);
  const bundleDigest = crypto
    .createHash('sha256')
    .update(bundleBytes)
    .digest('hex');
  const bundleKey = leaseScope
    ? buildLeaseScopedBundleKey(runId, generation, bundleDigest, leaseScope)
    : `bundles/${runId}-g${generation}.bundle`;
  const stored = await store.putBytes(
    bundleKey,
    bundleBytes,
  );
  if (stored.sha256 !== bundleDigest || stored.sizeBytes !== bundleBytes.byteLength) {
    throw new Error(
      `Candidate bundle upload verification failed for ${stored.uri}`,
    );
  }

  return {
    uri: stored.uri,
    sha256: bundleDigest,
    sizeBytes: bundleBytes.byteLength,
  };
}

function buildLeaseScopedBundleKey(
  runId: string,
  generation: number,
  bundleDigest: string,
  leaseScope: CandidateBundleLeaseScope,
): string {
  for (const [name, value] of Object.entries({
    orgId: leaseScope.orgId,
    runId,
    taskId: leaseScope.taskId,
  })) {
    if (!value.trim() || !/^[A-Za-z0-9._-]+$/.test(value)) {
      throw new Error(`Candidate bundle upload requires a safe ${name}`);
    }
  }
  if (!Number.isInteger(leaseScope.leaseEpoch) || leaseScope.leaseEpoch < 1) {
    throw new Error('Candidate bundle upload requires a positive integer leaseEpoch');
  }
  return `bundles/${leaseScope.orgId}/${runId}/g${generation}/${leaseScope.taskId}-e${leaseScope.leaseEpoch}-${bundleDigest.slice(0, 16)}.bundle`;
}

export async function materializeCandidateBundle(
  store: ObjectStore,
  bundleUri: string,
  bundleDigest: string,
  targetPath: string,
): Promise<void> {
  const bundleBytes = await store.getBytes(bundleUri, bundleDigest);
  const actualDigest = crypto
    .createHash('sha256')
    .update(bundleBytes)
    .digest('hex');
  if (actualDigest !== bundleDigest) {
    throw new Error(
      `Candidate bundle digest mismatch for ${bundleUri}: expected ${bundleDigest}, got ${actualDigest}`,
    );
  }

  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.writeFileSync(targetPath, bundleBytes, { mode: 0o600 });
  fs.chmodSync(targetPath, 0o600);
}

function resolveForgeKind(value: string | undefined): ForgeKind {
  if (
    value === 'github' ||
    value === 'ghe' ||
    value === 'gitlab' ||
    value === 'gitea'
  ) {
    return value;
  }
  throw new Error(`Unsupported worker source forge kind: ${value ?? 'missing'}`);
}

async function loadManagedBareMirrorSync(): Promise<ManagedBareMirrorSync> {
  const candidates = [
    '@aidevos-open/forge',
    fileURLToPath(
      new URL('../../../packages/forge/dist/index.js', import.meta.url),
    ),
  ];

  for (const candidate of candidates) {
    try {
      const forgeModule = (await import(candidate)) as {
        syncManagedBareMirror?: ManagedBareMirrorSync;
      };
      if (forgeModule.syncManagedBareMirror) {
        return forgeModule.syncManagedBareMirror;
      }
    } catch {
    }
  }

  throw new Error('Managed bare mirror sync is unavailable (fail-closed)');
}

function repositoryContainsCommit(repository: string, baseCommit: string): boolean {
  if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(baseCommit)) {
    return false;
  }
  try {
    execFileSync(
      'git',
      ['-c', 'safe.directory=*', '-C', repository, 'cat-file', '-e', `${baseCommit}^{commit}`],
      { stdio: ['ignore', 'ignore', 'ignore'] },
    );
    return true;
  } catch {
    return false;
  }
}

export async function resolveWorkerSourceRepo(
  input: WorkerSourceRepoInput,
): Promise<string> {
  const localRepoPath = input.project?.localRepoPath;
  if (
    localRepoPath &&
    fs.existsSync(localRepoPath) &&
    (!input.baseCommit || repositoryContainsCommit(localRepoPath, input.baseCommit))
  ) {
    return localRepoPath;
  }

  const project = input.project;
  if (!project?.forgeKind || !project.forgeInstance || !project.forgeRepoId) {
    throw new Error(
      'Project localRepoPath is unavailable and managed mirror coordinates are incomplete',
    );
  }
  if (!input.mirrorRoot) {
    throw new Error('mirrorRoot is required for worker managed mirror sync');
  }

  const syncManagedBareMirror =
    input.syncManagedBareMirror ?? (await loadManagedBareMirrorSync());
  const syncedMirror = syncManagedBareMirror({
    mirrorRoot: input.mirrorRoot,
    forgeKind: resolveForgeKind(project.forgeKind),
    forgeInstance: project.forgeInstance,
    forgeRepoId: project.forgeRepoId,
    defaultBranch: input.defaultBranch,
    token: input.token,
    remoteUrlOverride: input.remoteUrlOverride,
  });
  if (input.baseCommit && !repositoryContainsCommit(syncedMirror.mirrorDir, input.baseCommit)) {
    throw new Error(
      `Managed mirror ${syncedMirror.mirrorDir} does not contain baseCommit ${input.baseCommit} after refresh`,
    );
  }
  return syncedMirror.mirrorDir;
}

export interface ClaimedPayload {
  run: {
    id: string;
    orgId: string;
    projectId: string;
    specChangeKey: string;
    baseSha: string;
    headSha: string | null;
    diffSha: string | null;
    generation: number;
    requestKey?: string;
    templateSlug?: string;
    workflowTemplateSlug?: string;
  };
  task: {
    id: string;
    nodeKey: string;
    kind: 'agent' | 'script' | 'human_gate' | 'system';
    generation: number;
    leaseEpoch: number;
    input: {
      backend?: CoderBackendName;
      model?: string;
      modelRoute?: string;
      gatewayRoute?: string;
      wireApi?: 'responses' | 'chat';
      readOnly?: boolean;
      commands?: string[];
      immutablePaths?: string[];
      allowedWriteGlobs?: string[];
      targetPaths?: string[];
      specTitle?: string;
      timeoutSeconds?: number;
      implementerBackend?: CoderBackendName;
      implementerModel?: string;
      role?: WorkerIssueRole | 'repro' | 'implement' | 'verify' | 'cross_review';
      skipHydrate?: boolean;
      issueSnapshot?: unknown;
      triageReport?: unknown;
      investigateOutput?: unknown;
      upstreamOutputs?: Record<string, unknown>;
      rawIssueBody?: string;
      profile?: SpecSlopProfile;
      labels?: string[];
      allowedVerificationCommandPrefixes?: string[];
      existingChangeKeys?: string[];
      enforceAntiLaziness?: boolean;
      expectFailure?: boolean;
      workflowTemplateSlug?: string;
      offlineVerificationSummary?: Record<string, unknown>;
    };
  };
  project: {
    id: string;
    forgeKind?: string;
    forgeInstance?: string;
    forgeRepoId?: string;
    localRepoPath?: string;
  } | null;
  candidateBundleUri: string | null;
  candidateBundleDigest?: string;
  previousFailureFeedback?: PreviousFailureFeedback[];
  issueSnapshot?: unknown;
  triageReport?: unknown;
  upstreamOutputs?: Record<string, unknown>;
}

export interface AgentImplementationResult {
  stdout?: string;
  stderr?: string;
  triageReport?: unknown;
}

export type AgentImplementationHook = (ctx: {
  workdir: string;
  specChangeKey: string;
  baseSha: string;
  generation?: number;
  missionPrompt?: string;
  previousFailureFeedback?: PreviousFailureFeedback[];
  role?: WorkerIssueRole;
  issueSnapshot?: unknown;
}) => Promise<void | AgentImplementationResult>;

export function resolveAgentTimeoutSeconds(
  taskTimeoutSeconds?: number,
  envValue = process.env.AGENT_TIMEOUT_SECONDS,
): number {
  const clamp = (value: number): number => Math.min(3600, Math.max(60, Math.trunc(value)));
  const taskValue =
    taskTimeoutSeconds !== undefined && Number.isFinite(taskTimeoutSeconds)
      ? clamp(taskTimeoutSeconds)
      : undefined;
  const parsedEnv = envValue?.trim() ? Number(envValue) : Number.NaN;
  const envTimeout = Number.isFinite(parsedEnv) ? clamp(parsedEnv) : undefined;

  if (taskValue !== undefined && envTimeout !== undefined) return Math.max(taskValue, envTimeout);
  return taskValue ?? envTimeout ?? 900;
}

const TEMP_JUNK_PATHS = ['.aidevos', 'TASK.md', '.aidevos-open', 'workspace-input'];

function hasProductionSourceChange(file: string): boolean {
  const normalized = file.replace(/\\/g, '/').replace(/^\/+/, '');
  if (normalized.startsWith('openspec/') || normalized.startsWith('docs/')) return false;
  if (
    normalized.startsWith('tests/') ||
    /(^|\/)__tests__(\/|$)/.test(normalized) ||
    /\.test\.[^/]+$/.test(normalized) ||
    /\.spec\.[^/]+$/.test(normalized) ||
    /_test\.[^/]+$/.test(normalized) ||
    /\.d\.ts$/.test(normalized)
  ) {
    return false;
  }
  return /\.(?:ts|tsx|js|mjs|cjs|py|go|rs)$/.test(normalized);
}

function isComposeDemoVerification(input: {
  run: ClaimedPayload['run'];
  task: ClaimedPayload['task'];
  project: ClaimedPayload['project'];
}): boolean {
  const templateSlug =
    input.task.input.workflowTemplateSlug ??
    input.run.workflowTemplateSlug ??
    input.run.templateSlug;
  if (templateSlug === 'compose-demo') return true;
  if (input.run.requestKey?.split(':').includes('compose-demo')) return true;
  return input.project?.forgeRepoId === 'demo/sample-service';
}

function parseTargetPathFallback(proposalMarkdown: string): string[] {
  const section = proposalMarkdown.match(
    /^##\s+Target Paths[ \t]*\r?\n([\s\S]*?)(?=^##\s+|(?![\s\S]))/mi,
  );
  if (!section?.[1]) return [];

  const targetPaths: string[] = [];
  for (const rawLine of section[1].split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith('- ')) continue;
    const backticks = [...line.matchAll(/`([^`]+)`/g)].map((match) => match[1]!);
    const values = backticks.length > 0 ? backticks : [line.slice(2).trim()];
    targetPaths.push(...values.map((value) => value.trim()).filter(Boolean));
  }
  return [...new Set(targetPaths)];
}

function resolveDeclaredTargetPaths(input: {
  verifyDir: string;
  baseSha: string;
  specChangeKey: string;
  taskTargetPaths?: readonly string[];
}): string[] {
  if (input.taskTargetPaths && input.taskTargetPaths.length > 0) {
    return [...input.taskTargetPaths];
  }

  const proposalPath = path.posix.join(
    'openspec',
    'changes',
    input.specChangeKey,
    'proposal.md',
  );
  try {
    const proposalMarkdown = runGit(input.verifyDir, [
      'show',
      `${input.baseSha}:${proposalPath}`,
    ]);
    return [
      ...new Set([
        ...parseTargetPathsFromProposal(proposalMarkdown),
        ...parseTargetPathFallback(proposalMarkdown),
      ]),
    ];
  } catch {
    return [];
  }
}

function readBoundedFile(filePath: string, maxChars: number): string | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8').trim();
    if (!raw) return null;
    return raw.length > maxChars ? `${raw.slice(0, maxChars)}\n... [truncated]` : raw;
  } catch {
    return null;
  }
}

function formatFailureFeedbackBlock(feedback: PreviousFailureFeedback): string {
  const header =
    `- Generation g${feedback.generation} [${feedback.kind}/${feedback.slot}] ` +
    `failureCode=${feedback.failureCode ?? 'unknown'} exitCode=${feedback.exitCode ?? '?'}`;
  const summaryLine =
    feedback.summary === undefined ? '' : `  Review Summary: ${feedback.summary}`;
  const commentLines = (feedback.comments ?? []).map(
    (comment) => `  - ${comment.filePath}:${comment.lineNumber}: ${comment.body}`,
  );
  const cmdLine = feedback.commands?.length
    ? `  Commands: ${feedback.commands.join(' && ')}`
    : '';
  const logBlock = feedback.logs
    ? `\`\`\`\n${feedback.logs.slice(0, 3500)}\n\`\`\``
    : '';

  return [header, summaryLine, ...commentLines, cmdLine, logBlock].filter(Boolean).join('\n');
}

/**
 * Builds a deterministic, fresh-context mission prompt directly from the checked-out repository
 * at exact `baseSha`: combines in-repo `WORKFLOW.md` policy, OpenSpec proposal/design/tasks,
 * declared Target Paths, and (on rework generation > 1) exact previous failure logs so the
 * coding CLI can fix failing checks without repeating past mistakes.
 */
export function buildAgentMissionPrompt(input: {
  workdir: string;
  specChangeKey: string;
  generation: number;
  targetPaths?: string[];
  previousFailureFeedback?: PreviousFailureFeedback[];
  reworkBaseRestored?: boolean;
}): string {
  const sections: string[] = [
    `Implement OpenSpec \`openspec/changes/${input.specChangeKey}/\` cleanly (generation g${input.generation}).`,
    `Strict rules: Stay strictly within declared Target Paths, never modify immutable CI/verification guard paths, never weaken tests, and leave zero temporary junk files.`,
  ];

  if (input.reworkBaseRestored) {
    sections.push(
      `## Incremental Rework Workspace\n` +
        `Previous generation changes are restored for incremental repair. The previous generation's edits are already restored in the workspace. Inspect \`git status\` / \`git diff\`, then apply only the minimal fix needed to pass verification. Do not reimplement from scratch.`,
    );
  }

  if (input.targetPaths && input.targetPaths.length > 0) {
    sections.push(`## Declared Target Paths\n${input.targetPaths.map((p) => `- \`${p}\``).join('\n')}`);
  }

  const workflowPolicy = readBoundedFile(path.join(input.workdir, 'WORKFLOW.md'), 3000);
  if (workflowPolicy) {
    sections.push(`## In-Repo WORKFLOW.md Policy\n${workflowPolicy}`);
  }

  const specDir = path.join(input.workdir, 'openspec', 'changes', input.specChangeKey);
  const proposal = readBoundedFile(path.join(specDir, 'proposal.md'), 4000);
  if (proposal) sections.push(`## OpenSpec proposal.md\n${proposal}`);
  const design = readBoundedFile(path.join(specDir, 'design.md'), 3000);
  if (design) sections.push(`## OpenSpec design.md\n${design}`);
  const tasks = readBoundedFile(path.join(specDir, 'tasks.md'), 3000);
  if (tasks) sections.push(`## OpenSpec tasks.md\n${tasks}`);

  if (input.previousFailureFeedback && input.previousFailureFeedback.length > 0) {
    const blocks = input.previousFailureFeedback.map(formatFailureFeedbackBlock);
    sections.push(
      `## Previous Generation Verification Failure (MUST FIX IN g${input.generation})\n` +
        `The previous attempt failed deterministic verification. Analyze the exact error output below and fix the root cause:\n\n` +
        blocks.join('\n\n'),
    );
  }

  return sections.join('\n\n');
}

export function buildSpecAuthoringMissionPrompt(input: SpecAuthoringMissionInput): string {
  const prompt = buildBaseAuthorSpecMissionPrompt({
    ...input,
    previousFailureFeedback: [],
  });
  if (!input.previousFailureFeedback?.length) {
    return prompt;
  }

  const blocks = input.previousFailureFeedback.map(formatFailureFeedbackBlock);
  return (
    prompt +
    `\n\n## Previous Generation Verification Failure (MUST FIX IN g${input.generation})\n` +
    blocks.join('\n\n') +
    `\n\nResolve these exact failures before completing authoring generation g${input.generation}.`
  );
}

export const buildAuthorSpecMissionPrompt = buildSpecAuthoringMissionPrompt;

export function loadWorkerConfig(): WorkerRuntimeConfig {
  const objectStoreRoot = path.resolve(
    process.env.OBJECT_STORE_ROOT ?? './.local-objects',
  );
  const providerEnv = process.env.SANDBOX_PROVIDER;
  const sandboxProviderKind =
    providerEnv === 'kubernetes' || providerEnv === 'kata' ? providerEnv : 'docker';
  return {
    workerId: process.env.WORKER_ID ?? `worker-${process.pid}`,
    controlPlaneUrl: process.env.CONTROL_PLANE_URL ?? 'http://127.0.0.1:4100',
    workerAuthToken: process.env.WORKER_AUTH_TOKEN,
    objectStoreRoot,
    mirrorRoot: path.resolve(
      process.env.MIRROR_ROOT ?? path.join(objectStoreRoot, 'mirrors'),
    ),
    workspaceRoot: process.env.SANDBOX_WORKSPACE_ROOT
      ? path.resolve(process.env.SANDBOX_WORKSPACE_ROOT)
      : undefined,
    sandboxProviderKind,
    sandboxImage: process.env.SANDBOX_IMAGE ?? 'node:24-alpine',
    llmGatewayEndpoint: process.env.LLM_GATEWAY_ENDPOINT,
    concurrency: Number(process.env.WORKER_CONCURRENCY ?? 2),
    leaseSeconds: DEFAULT_LEASE_SECONDS,
    heartbeatSeconds: DEFAULT_HEARTBEAT_SECONDS,
    pollIntervalMs: Number(process.env.WORKER_POLL_MS ?? 2500),
  };
}

function workerHeaders(config: WorkerRuntimeConfig): Record<string, string> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (config.workerAuthToken) {
    headers.authorization = `Bearer ${config.workerAuthToken}`;
  }
  return headers;
}

async function emitWorkerLog(
  config: WorkerRuntimeConfig,
  claimed: ClaimedPayload,
  stage: string,
): Promise<void> {
  try {
    await fetch(config.controlPlaneUrl + '/api/v1/worker/logs', {
      method: 'POST',
      headers: workerHeaders(config),
      signal: AbortSignal.timeout(2000),
      body: JSON.stringify({
        orgId: claimed.run.orgId,
        runId: claimed.run.id,
        taskId: claimed.task.id,
        generation: claimed.task.generation,
        leaseEpoch: claimed.task.leaseEpoch,
        leaseOwner: config.workerId,
        stage,
        chunk: stage,
      }),
    });
  } catch {
    // Progress transport failures must never fail task execution.
  }
}

function gitArgs(args: string[]): string[] {
  return [
    '-c',
    'safe.directory=*',
    '-c',
    'core.hooksPath=/dev/null',
    '-c',
    'user.name=aidevos-open',
    '-c',
    'user.email=bot@aidevos-open.local',
    ...args,
  ];
}

function runGit(cwd: string, args: string[]): string {
  return execFileSync('git', gitArgs(args), {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function runGitBinary(cwd: string, args: string[]): Buffer {
  return execFileSync('git', gitArgs(args), {
    cwd,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

export function restorePreviousGenerationCandidate(input: {
  workdir: string;
  objectStoreRoot: string;
  runId: string;
  generation: number;
  baseSha: string;
  candidateBundlePath?: string;
  candidateBundleDigest?: string;
}): boolean {
  if (input.generation <= 1) return false;

  let bundlePath = input.candidateBundlePath;
  if (!bundlePath) {
    const bundlesDir = path.join(input.objectStoreRoot, 'bundles');
    if (!fs.existsSync(bundlesDir)) return false;

    const bundlePrefix = `${input.runId}-g${input.generation - 1}-e`;
    const bundleSuffix = '.bundle';
    const previousBundles = fs
      .readdirSync(bundlesDir, { withFileTypes: true })
      .flatMap((entry) => {
        if (!entry.isFile() || !entry.name.startsWith(bundlePrefix) || !entry.name.endsWith(bundleSuffix)) {
          return [];
        }

        const leaseEpochText = entry.name.slice(bundlePrefix.length, -bundleSuffix.length);
        if (!/^\d+$/.test(leaseEpochText)) return [];

        return [{ fileName: entry.name, leaseEpoch: Number(leaseEpochText) }];
      })
      .sort((left, right) => right.leaseEpoch - left.leaseEpoch);

    const previousBundle = previousBundles[0];
    if (!previousBundle) return false;
    bundlePath = path.join(bundlesDir, previousBundle.fileName);
  }

  if (input.candidateBundleDigest) {
    const actualDigest = crypto
      .createHash('sha256')
      .update(fs.readFileSync(bundlePath))
      .digest('hex');
    if (actualDigest !== input.candidateBundleDigest) {
      throw new Error(
        `Previous candidate bundle digest mismatch: expected ${input.candidateBundleDigest}, got ${actualDigest}`,
      );
    }
  }

  runGit(input.workdir, ['fetch', bundlePath, 'HEAD']);
  try {
    runGit(input.workdir, ['merge-base', '--is-ancestor', input.baseSha, 'FETCH_HEAD']);
  } catch (error) {
    const exitStatus =
      typeof error === 'object' && error !== null && 'status' in error
        ? (error as { status?: unknown }).status
        : undefined;
    if (exitStatus === 1) return false;
    throw error;
  }

  const previousCandidatePatch = runGitBinary(input.workdir, [
    'diff',
    '--binary',
    input.baseSha,
    'FETCH_HEAD',
  ]);
  execFileSync('git', gitArgs(['apply', '--whitespace=nowarn', '-']), {
    cwd: input.workdir,
    input: previousCandidatePatch,
    stdio: ['pipe', 'ignore', 'pipe'],
  });

  return true;
}

function makeScratchDir(config: WorkerRuntimeConfig): string {
  const base = config.workspaceRoot ?? os.tmpdir();
  fs.mkdirSync(base, { recursive: true });
  const dir = fs.mkdtempSync(path.join(base, 'aidevos-worker-'));
  fs.chmodSync(dir, 0o777);
  return dir;
}

export function resolveGatewayEndpointForRoute(
  baseEndpoint: string | undefined,
  backend: CoderBackendName,
  gatewayRoute?: string,
): string | undefined {
  const trimmedRoute = gatewayRoute?.trim();
  const normalizedRoute = trimmedRoute
    ? trimmedRoute
      .replace(/^\/?routes\//, '')
      .replace(/^\/+|\/+$/g, '')
    : undefined;
  if (normalizedRoute !== undefined) {
    if (!normalizedRoute || normalizedRoute.includes('/') || normalizedRoute.includes('..')) {
      throw new Error('INVALID_GATEWAY_ROUTE: route ID must not contain path traversal');
    }
    if (!baseEndpoint) return undefined;
    const origin = new URL(baseEndpoint).origin;
    const routePath = `/routes/${encodeURIComponent(normalizedRoute)}`;
    return backend === 'claude-code' ? `${origin}${routePath}` : `${origin}${routePath}/v1`;
  }

  if (!baseEndpoint) return undefined;
  return backend === 'claude-code'
    ? baseEndpoint.replace(/\/v1\/?$/, '')
    : baseEndpoint;
}

function assertSupportedCoderBackend(backend: CoderBackendName | undefined): void {
  if (backend === 'acp') {
    throw new Error('UNSUPPORTED_CODER_BACKEND: acp backend is not implemented');
  }
}

function resolveCliBackend(
  backend: CoderBackendName,
): Extract<CoderBackendName, 'claude-code' | 'codex' | 'opencode' | 'internal-cli'> {
  assertSupportedCoderBackend(backend);
  return backend === 'claude-code' ||
    backend === 'codex' ||
    backend === 'opencode' ||
    backend === 'internal-cli'
    ? backend
    : 'codex';
}

export function buildGatewaySettings(
  config: WorkerRuntimeConfig,
  backend: CoderBackendName,
  model: string,
  modelRoute?: string,
  gatewayRoute?: string,
  wireApi?: 'responses' | 'chat',
) {
  assertSupportedCoderBackend(backend);
  const gatewayEndpoint = resolveGatewayEndpointForRoute(
    config.llmGatewayEndpoint,
    backend,
    gatewayRoute,
  );
  const caBundleMount = process.env.LLM_GATEWAY_CA_BUNDLE?.trim() || undefined;
  const gatewayEnv = gatewayEndpoint
    ? buildGatewayRuntimeEnv(
        {
          endpoint: gatewayEndpoint,
          protocol: backend === 'claude-code' ? 'anthropic-compatible' : 'openai-compatible',
          models: { [modelRoute ?? 'coding-primary']: model },
          auth: { kind: 'api_key', secretRef: 'gateway://managed' },
          ...(caBundleMount ? { caBundleMount } : {}),
          network: 'private',
        },
        modelRoute ?? 'coding-primary',
      )
    : {};
  const sentinelEnv: Record<string, string> =
    backend === 'claude-code'
      ? { ANTHROPIC_API_KEY: GATEWAY_MANAGED_API_KEY_SENTINEL }
      : backend === 'codex' || backend === 'opencode' || backend === 'internal-cli'
        ? { OPENAI_API_KEY: GATEWAY_MANAGED_API_KEY_SENTINEL }
        : {};

  return {
    gatewayEndpoint,
    gatewayEnv,
    sentinelEnv,
    wireApi:
      wireApi ??
      (process.env.CODEX_WIRE_API === 'chat' ? ('chat' as const) : ('responses' as const)),
  };
}

function makeTreeMode(rootDir: string, writable: boolean): void {
  try {
    execFileSync('chmod', ['-R', writable ? 'a+rwX' : 'a+rX', rootDir], {
      stdio: ['ignore', 'ignore', 'ignore'],
    });
  } catch {
    // fallback if chmod unavailable
  }
}

function stripJunkFiles(workdir: string): void {
  for (const junk of TEMP_JUNK_PATHS) {
    const full = path.join(workdir, junk);
    if (fs.existsSync(full)) {
      execFileSync('chmod', ['-R', 'u+rwX', full], {
        stdio: ['ignore', 'ignore', 'ignore'],
      });
      fs.rmSync(full, { recursive: true, force: true });
    }
  }
}

function resolveAuthorSpecDirectory(workdir: string, reservedChangeKey: string): string {
  if (!/^[a-z0-9][a-z0-9-]{1,62}$/.test(reservedChangeKey)) {
    throw new Error('Invalid reservedChangeKey for path-locked spec authoring');
  }
  return path.join(workdir, 'openspec', 'changes', reservedChangeKey);
}

function resolveIssueSnapshot(
  claimed: ClaimedPayload,
): unknown {
  return claimed.task.input.issueSnapshot ?? claimed.issueSnapshot;
}

function resolveUpstreamInvestigateOutput(claimed: ClaimedPayload): unknown {
  const taskInput = claimed.task.input;
  const candidates = [
    taskInput.investigateOutput,
    taskInput.triageReport,
    taskInput.upstreamOutputs?.investigate,
    claimed.upstreamOutputs?.investigate,
    claimed.triageReport,
  ];
  return candidates.find((candidate) => candidate !== undefined);
}

function assertAuthorSpecDiffScoped(input: {
  workdir: string;
  baseSha: string;
  reservedChangeKey: string;
}): void {
  runGit(input.workdir, ['add', '-N', '-A']);
  const rawDiffZ = runGitBinary(input.workdir, [
    'diff',
    '--raw',
    '-z',
    input.baseSha,
  ]).toString('utf8');
  const policy = evaluateDiffPolicy({
    changedFiles: [],
    rawDiffZ,
    allowedWriteGlobs: [`openspec/changes/${input.reservedChangeKey}/**`],
    forbidExecutables: true,
  });
  if (!policy.allowed) {
    throw new Error(
      `author_spec path lock rejected candidate: ${policy.violations
        .map((violation) => `${violation.code}:${violation.file}`)
        .join(', ')}`,
    );
  }
}

export async function runWorkerOnce(options: {
  config: WorkerRuntimeConfig;
  sandboxProvider: SandboxProvider;
  agentHandler?: AgentImplementationHook;
  syncManagedBareMirror?: ManagedBareMirrorSync;
}): Promise<{ processed: boolean; nodeKey?: string; status?: 'succeeded' | 'failed' }> {
  const { config, sandboxProvider } = options;

  const headers = workerHeaders(config);
  const claimRes = await fetch(`${config.controlPlaneUrl}/api/v1/worker/claim`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      workerId: config.workerId,
      leaseSeconds: config.leaseSeconds,
    }),
  });
  if (!claimRes.ok) return { processed: false };

  const { claimed } = (await claimRes.json()) as { claimed: ClaimedPayload | null };
  if (!claimed) return { processed: false };

  const { run, task, project, candidateBundleUri } = claimed;
  let leaseLost = false;
  let activeHandle: Awaited<ReturnType<SandboxProvider['start']>> | null = null;

  const sendHeartbeat = async () => {
    try {
      const res = await fetch(`${config.controlPlaneUrl}/api/v1/worker/heartbeat`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          orgId: run.orgId,
          runId: run.id,
          taskId: task.id,
          generation: task.generation,
          leaseEpoch: task.leaseEpoch,
          leaseOwner: config.workerId,
          leaseSeconds: config.leaseSeconds,
        }),
      });
      if (res.status === 409) {
        leaseLost = true;
        if (activeHandle) {
          await sandboxProvider.terminate(activeHandle).catch(() => undefined);
        }
      }
    } catch {
      // transient network error; retry on next tick
    }
  };

  await sendHeartbeat();
  const hbTimer = setInterval(() => void sendHeartbeat(), config.heartbeatSeconds * 1000);
  const scratchDir = makeScratchDir(config);
  const objectStore = createWorkerObjectStore(config, process.env);
  const hydrateRegistries = parseHydrateRegistries(process.env.HYDRATE_REGISTRIES);

  const resolveSourceRepo = async () =>
    resolveWorkerSourceRepo({
      project,
      mirrorRoot: config.mirrorRoot,
      baseCommit: run.baseSha,
      token: project?.forgeKind
        ? process.env[`${project.forgeKind.toUpperCase()}_TOKEN`]
        : undefined,
      syncManagedBareMirror: options.syncManagedBareMirror,
    });

  const resolveCandidateBundlePath = async (targetPath: string) => {
    if (!candidateBundleUri) {
      throw new Error('Missing candidate bundle URI');
    }
    if (claimed.candidateBundleDigest) {
      await materializeCandidateBundle(
        objectStore,
        candidateBundleUri,
        claimed.candidateBundleDigest,
        targetPath,
      );
      return targetPath;
    }
    if (candidateBundleUri.startsWith('file://')) {
      return path.resolve(candidateBundleUri.slice('file://'.length));
    }
    throw new Error(
      `Missing candidate bundle digest for non-file URI (fail-closed): ${candidateBundleUri}`,
    );
  };

  try {
    if (task.kind === 'agent') {
      assertSupportedCoderBackend(task.input.backend);
      assertSupportedCoderBackend(task.input.implementerBackend);
      if (task.input.role === 'investigate') {
        task.input.readOnly = true;
        const sourceRepo = await resolveSourceRepo();

        const workdir = path.join(scratchDir, 'worktree');
        execFileSync(
          'git',
          [
            '-c',
            'safe.directory=*',
            '-c',
            'core.hooksPath=/dev/null',
            'clone',
            '--no-hardlinks',
            sourceRepo,
            workdir,
          ],
          { stdio: ['ignore', 'pipe', 'pipe'] },
        );
        runGit(workdir, ['checkout', '--detach', run.baseSha]);
        const issueSnapshot = resolveIssueSnapshot(claimed);
        const shouldSkipHydrate = task.input.skipHydrate ?? true;
        stageIssueSnapshot(workdir, issueSnapshot);
        makeTreeMode(workdir, !shouldSkipHydrate);

        if (shouldSkipHydrate) {
          await emitWorkerLog(config, claimed, 'hydrate_skipped');
        } else {
          await emitWorkerLog(config, claimed, 'hydrate_started');
          await sandboxProvider.hydrate({
            attempt: {
              orgId: run.orgId,
              runId: run.id,
              taskId: task.id,
              generation: task.generation,
              leaseEpoch: task.leaseEpoch,
            },
            source: { digest: run.baseSha, uri: `file://${workdir}` },
            toolchain: { imageDigest: config.sandboxImage, language: 'node' },
            registries: hydrateRegistries,
            deadline: new Date(Date.now() + 300_000).toISOString(),
          });
          makeTreeMode(workdir, false);
        }

        const missionPrompt = buildInvestigateMissionPrompt({
          workdir,
          issueSnapshot,
          rawIssueBody: task.input.rawIssueBody,
          profile: task.input.profile,
          labels: task.input.labels,
          baseSha: run.baseSha,
          reservedChangeKey: run.specChangeKey,
        });
        let agentOutput = '';
        let agentStdout = '';
        let agentStderr = '';

        await emitWorkerLog(config, claimed, 'agent_started');
        if (options.agentHandler) {
          const handlerResult = await options.agentHandler({
            workdir,
            specChangeKey: run.specChangeKey,
            baseSha: run.baseSha,
            generation: run.generation,
            missionPrompt,
            previousFailureFeedback: claimed.previousFailureFeedback,
            role: 'investigate',
            issueSnapshot,
          });
          agentStdout =
            handlerResult?.stdout ??
            (handlerResult?.triageReport === undefined
              ? ''
              : JSON.stringify(handlerResult.triageReport));
          agentStderr = handlerResult?.stderr ?? '';
          agentOutput = agentStdout;
        } else {
          const backend: CoderBackendName = task.input.backend ?? 'demo';
          const resolvedModel =
            task.input.model?.trim() ||
            (backend === 'claude-code'
              ? process.env.CLAUDE_MODEL ?? 'claude-sonnet-4-5'
              : backend === 'opencode'
                ? process.env.OPENCODE_MODEL ?? process.env.DEFAULT_AGENT_MODEL ?? 'gpt-5-codex'
                : process.env.CODEX_MODEL ?? process.env.DEFAULT_AGENT_MODEL ?? 'gpt-5-codex');
          const cliBackend = resolveCliBackend(backend);
          const gateway = buildGatewaySettings(
            config,
            backend,
            resolvedModel,
            task.input.modelRoute,
            task.input.gatewayRoute,
            task.input.wireApi,
          );
          const cliPlan = buildFreshContextCliPlan({
            backend: cliBackend,
            prompt: missionPrompt,
            model: resolvedModel,
            readOnly: true,
            baseEnv: { ...gateway.gatewayEnv, ...gateway.sentinelEnv },
            gatewayUrl: gateway.gatewayEndpoint,
            wireApi: task.input.wireApi ?? gateway.wireApi,
            containerized: true,
            customCommandTemplate: process.env.INTERNAL_CLI_CMD,
          });
          const sandboxCmd =
            backend === 'demo'
              ? [
                  'node',
                  '-e',
                  'console.log(JSON.stringify({baseSha:process.env.AIDEVOS_BASE_SHA,classification:"bug",confidence:"HIGH",summary:"Demo investigation completed",citations:[]}))',
                ]
              : [cliPlan.executable, ...cliPlan.args];

          activeHandle = await sandboxProvider.start({
            attempt: {
              orgId: run.orgId,
              runId: run.id,
              taskId: task.id,
              generation: task.generation,
              leaseEpoch: task.leaseEpoch,
            },
            input: { digest: run.baseSha, uri: `file://${workdir}` },
            toolchain: { imageDigest: config.sandboxImage, language: 'node' },
            network: 'gateway-only',
            readOnlyWorkspace: true,
            limits: {
              cpuMillis: 1000,
              memoryMiB: 512,
              pidsLimit: 128,
              timeoutSeconds: resolveAgentTimeoutSeconds(task.input.timeoutSeconds),
            },
            command: sandboxCmd,
            env: {
              CI: 'true',
              AIDEVOS_BASE_SHA: run.baseSha,
              ...cliPlan.env,
            },
            deadline: new Date(
              Date.now() + resolveAgentTimeoutSeconds(task.input.timeoutSeconds) * 1000,
            ).toISOString(),
          });

          const agentRes = await sandboxProvider.observe(activeHandle);
          activeHandle = null;
          if (leaseLost) return { processed: true, nodeKey: task.nodeKey, status: 'failed' };
          if (agentRes.exitCode !== 0 || agentRes.timedOut) {
            throw new Error(
              `Investigate sandbox failed (exit=${agentRes.exitCode}, timedOut=${agentRes.timedOut}): ${agentRes.stdout.slice(0, 400)}`,
            );
          }
          agentStdout = agentRes.stdout;
          agentStderr = agentRes.stderr;
          agentOutput = agentStdout;
        }

        const triageReport = parseTriageReportOutput(agentOutput, run.baseSha);
        const emptyDiff = extractCanonicalGitDiff({
          workdir,
          baseSha: run.baseSha,
          headSha: run.baseSha,
        });
        if (leaseLost) return { processed: true, nodeKey: task.nodeKey, status: 'failed' };

        await fetch(`${config.controlPlaneUrl}/api/v1/worker/complete`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            orgId: run.orgId,
            runId: run.id,
            taskId: task.id,
            generation: task.generation,
            leaseEpoch: task.leaseEpoch,
            leaseOwner: config.workerId,
            status: 'succeeded',
            headSha: run.baseSha,
            diffSha: emptyDiff.diffSha,
            unifiedDiff: emptyDiff.unifiedDiff,
            tokenUsage: extractAgentTokenUsage(agentStdout, agentStderr),
            output: {
              triageReport,
              changedFiles: [],
              readOnlyWorkspace: true,
            },
          }),
        });
        return { processed: true, nodeKey: task.nodeKey, status: 'succeeded' };
      }

      const isReadOnlyReview = Boolean(task.input.readOnly || task.nodeKey === 'cross_review');

      // Read-only cross-model review runs against the checked-out candidate bundle
      if (isReadOnlyReview) {
        if (!candidateBundleUri || !run.headSha) {
          throw new Error('Missing candidate bundle URI or headSha for cross_review');
        }
        const bundlePath = await resolveCandidateBundlePath(
          path.join(scratchDir, 'cross-review.bundle'),
        );
        const reviewDir = path.join(scratchDir, 'review');
        execFileSync('git', ['-c', 'core.hooksPath=/dev/null', 'clone', bundlePath, reviewDir], {
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        runGit(reviewDir, ['checkout', '--detach', run.headSha]);
        fs.chmodSync(reviewDir, 0o755);

        const reviewerBackend: CoderBackendName = task.input.backend ?? 'codex';
        const implementerBackend: CoderBackendName = task.input.implementerBackend ?? 'claude-code';
        const reviewerModel =
          resolveReviewerModel(task.input, process.env) ?? 'claude-sonnet-4-5';
        const implementerModel =
          task.input.implementerModel?.trim() ||
          process.env.DEFAULT_AGENT_MODEL?.trim() ||
          process.env.CODEX_MODEL?.trim();
        const cliBackend = resolveCliBackend(reviewerBackend);
        const missionPrompt = buildSpecAuditorMissionPrompt({
          workdir: reviewDir,
          specChangeKey: run.specChangeKey,
          generation: run.generation,
          baseSha: run.baseSha,
          headSha: run.headSha,
          declaredTargetPaths: task.input.targetPaths,
          offlineVerificationSummary: task.input.offlineVerificationSummary,
        });
        const gateway = buildGatewaySettings(
          config,
          reviewerBackend,
          reviewerModel,
          task.input.modelRoute,
          task.input.gatewayRoute,
          task.input.wireApi,
        );
        const cliPlan = buildFreshContextCliPlan({
          backend: cliBackend,
          prompt: missionPrompt,
          model: reviewerModel,
          readOnly: true,
          baseEnv: { ...gateway.gatewayEnv, ...gateway.sentinelEnv },
          gatewayUrl: gateway.gatewayEndpoint,
          wireApi: task.input.wireApi ?? gateway.wireApi,
          containerized: true,
          customCommandTemplate: process.env.INTERNAL_CLI_CMD,
        });

        const reviewCmd =
          reviewerBackend === 'demo'
            ? [
                'node',
                '-e',
                'console.log(JSON.stringify({verdict:"approve",summary:"Independent read-only check passed",findings:[]}))',
              ]
            : [cliPlan.executable, ...cliPlan.args];

        activeHandle = await sandboxProvider.start({
          attempt: {
            orgId: run.orgId,
            runId: run.id,
            taskId: task.id,
            generation: task.generation,
            leaseEpoch: task.leaseEpoch,
          },
          input: { digest: run.diffSha ?? '0'.repeat(64), uri: `file://${reviewDir}` },
          toolchain: { imageDigest: config.sandboxImage, language: 'node' },
          network: 'gateway-only',
          readOnlyWorkspace: true,
          limits: {
            cpuMillis: 1000,
            memoryMiB: 512,
            pidsLimit: 128,
            timeoutSeconds: task.input.timeoutSeconds ?? 300,
          },
          command: reviewCmd,
          env: cliPlan.env,
          deadline: new Date(Date.now() + (task.input.timeoutSeconds ?? 300) * 1000).toISOString(),
        });

        const res = await sandboxProvider.observe(activeHandle);
        activeHandle = null;
        if (leaseLost) return { processed: true, nodeKey: task.nodeKey, status: 'failed' };

        const report = parseCrossModelReview(res.stdout);
        const gate = evaluateCrossModelGate({
          implementerBackend,
          reviewerBackend,
          implementerModelRoute: implementerModel,
          reviewerModelRoute: reviewerModel,
          requireHeterogeneousModel: true,
          report,
        });

        await fetch(`${config.controlPlaneUrl}/api/v1/worker/complete`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            orgId: run.orgId,
            runId: run.id,
            taskId: task.id,
            generation: task.generation,
            leaseEpoch: task.leaseEpoch,
            leaseOwner: config.workerId,
            status: gate.passed ? 'succeeded' : 'failed',
            failureCode: gate.passed ? undefined : gate.reason,
            headSha: run.headSha,
            diffSha: run.diffSha ?? undefined,
            tokenUsage: extractAgentTokenUsage(res.stdout, res.stderr),
            output: {
              crossModelReview: report,
              gate,
              logs: formatSpecAuditorFeedback(report, gate),
            },
          }),
        });
        return { processed: true, nodeKey: task.nodeKey, status: gate.passed ? 'succeeded' : 'failed' };
      }

      // Standard implementation agent task
      const sourceRepo = await resolveSourceRepo();

      const workdir = path.join(scratchDir, 'worktree');
      execFileSync(
        'git',
        ['-c', 'safe.directory=*', '-c', 'core.hooksPath=/dev/null', 'clone', '--no-hardlinks', sourceRepo, workdir],
        {
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      );
      runGit(workdir, ['checkout', '--detach', run.baseSha]);
      const isAuthorSpec = task.input.role === 'author_spec';
      const shouldSkipHydrate = isAuthorSpec
        ? task.input.skipHydrate ?? true
        : task.input.skipHydrate === true;
      const issueSnapshot = resolveIssueSnapshot(claimed);
      let authorSpecDirectory: string | undefined;
      if (isAuthorSpec) {
        authorSpecDirectory = resolveAuthorSpecDirectory(workdir, run.specChangeKey);
        stageIssueSnapshot(workdir, issueSnapshot);
        makeTreeMode(workdir, !shouldSkipHydrate);
        fs.mkdirSync(authorSpecDirectory, { recursive: true });
      } else {
        makeTreeMode(workdir, true);
      }

      const shouldRestorePreviousCandidate =
        run.generation > 1 &&
        claimed.previousFailureFeedback !== undefined &&
        claimed.previousFailureFeedback.length > 0;
      let reworkBaseRestored = false;
      if (shouldRestorePreviousCandidate) {
        let candidateBundlePath: string | undefined;
        if (candidateBundleUri && claimed.candidateBundleDigest) {
          candidateBundlePath = await resolveCandidateBundlePath(
            path.join(scratchDir, 'previous-candidate.bundle'),
          );
        } else if (candidateBundleUri?.startsWith('file://')) {
          candidateBundlePath = path.resolve(
            candidateBundleUri.slice('file://'.length),
          );
        } else if (objectStore.kind === 's3') {
          throw new Error(
            'Previous candidate bundle URI and digest are required for S3 rework restoration',
          );
        }

        reworkBaseRestored = restorePreviousGenerationCandidate({
          workdir,
          objectStoreRoot: config.objectStoreRoot,
          runId: run.id,
          generation: run.generation,
          baseSha: run.baseSha,
          candidateBundlePath,
          candidateBundleDigest: claimed.candidateBundleDigest,
        });
        makeTreeMode(workdir, true);
      }

      if (authorSpecDirectory) {
        makeTreeMode(authorSpecDirectory, true);
      }

      // Phase 1: Hydrate dependencies unless the role explicitly opts out.
      if (shouldSkipHydrate) {
        await emitWorkerLog(config, claimed, 'hydrate_skipped');
      } else {
        await emitWorkerLog(config, claimed, 'hydrate_started');
        await sandboxProvider.hydrate({
          attempt: {
            orgId: run.orgId,
            runId: run.id,
            taskId: task.id,
            generation: task.generation,
            leaseEpoch: task.leaseEpoch,
          },
          source: { digest: run.baseSha, uri: `file://${workdir}` },
          toolchain: { imageDigest: config.sandboxImage, language: 'node' },
          registries: hydrateRegistries,
          deadline: new Date(Date.now() + 300_000).toISOString(),
        });
        if (authorSpecDirectory) {
          makeTreeMode(workdir, false);
          makeTreeMode(authorSpecDirectory, true);
        }
      }

      const missionPrompt = isAuthorSpec
        ? buildSpecAuthoringMissionPrompt({
            workdir,
            generation: run.generation,
            issueSnapshot,
            rawIssueBody: task.input.rawIssueBody,
            profile: task.input.profile,
            labels: task.input.labels,
            baseSha: run.baseSha,
            reservedChangeKey: run.specChangeKey,
            upstreamInvestigateOutput: resolveUpstreamInvestigateOutput(claimed),
            previousFailureFeedback: claimed.previousFailureFeedback,
            reworkBaseRestored,
          })
        : buildAgentMissionPrompt({
            workdir,
            specChangeKey: run.specChangeKey,
            generation: run.generation,
            targetPaths: task.input.targetPaths ?? task.input.allowedWriteGlobs,
            previousFailureFeedback: claimed.previousFailureFeedback,
            reworkBaseRestored,
          });

      await emitWorkerLog(config, claimed, 'agent_started');
      let agentStdout = '';
      let agentStderr = '';
      if (options.agentHandler) {
        // Explicit test harness injection only
        const handlerResult = await options.agentHandler({
          workdir,
          specChangeKey: run.specChangeKey,
          baseSha: run.baseSha,
          generation: run.generation,
          missionPrompt,
          previousFailureFeedback: claimed.previousFailureFeedback,
          role: task.input.role === 'author_spec' ? 'author_spec' : undefined,
          issueSnapshot,
        });
        agentStdout = handlerResult?.stdout ?? '';
        agentStderr = handlerResult?.stderr ?? '';
      } else {
        // Phase 2: Execute Coding CLI inside isolated gateway-only container (zero DB/Docker/Forge secrets)
        const backend: CoderBackendName = task.input.backend ?? 'demo';
        const resolvedModel =
          task.input.model?.trim() ||
          (backend === 'claude-code'
            ? process.env.CLAUDE_MODEL ?? 'claude-sonnet-4-5'
            : backend === 'opencode'
              ? process.env.OPENCODE_MODEL ?? process.env.DEFAULT_AGENT_MODEL ?? 'gpt-5-codex'
              : process.env.CODEX_MODEL ?? process.env.DEFAULT_AGENT_MODEL ?? 'gpt-5-codex');
        const cliBackend = resolveCliBackend(backend);
        const gateway = buildGatewaySettings(
          config,
          backend,
          resolvedModel,
          task.input.modelRoute,
          task.input.gatewayRoute,
          task.input.wireApi,
        );
        const cliPlan = buildFreshContextCliPlan({
          backend: cliBackend,
          prompt: missionPrompt,
          model: resolvedModel,
          readOnly: false,
          baseEnv: { ...gateway.gatewayEnv, ...gateway.sentinelEnv },
          gatewayUrl: gateway.gatewayEndpoint,
          wireApi: task.input.wireApi ?? gateway.wireApi,
          containerized: true,
          customCommandTemplate: process.env.INTERNAL_CLI_CMD,
        });

        const demoImplementationCommand = [
          'node',
          '-e',
          `const fs=require('fs');const p='src/health.mjs';if(fs.existsSync(p)){fs.writeFileSync(p,'export function getHealth(){return {status:"ok",version:"1.0.0",spec:"${run.specChangeKey}"};}\\n');}else{fs.mkdirSync('src',{recursive:true});fs.writeFileSync('src/delivered-${run.specChangeKey.replace(/[^a-zA-Z0-9_-]/g, '')}.ts','export const deliveredSpec="${run.specChangeKey}";\\n');}`,
        ];
        const demoAuthorSpecCommand = [
          'node',
          '-e',
          [
            'const fs=require("fs"),p=require("path");',
            'const key=process.env.AIDEVOS_RESERVED_CHANGE_KEY;',
            'if(!/^[a-z0-9][a-z0-9-]{1,62}$/.test(key))process.exit(2);',
            'const dir=p.join("openspec","changes",key);',
            'fs.mkdirSync(p.join(dir,"specs","demo"),{recursive:true});',
            'fs.writeFileSync(p.join(dir,".openspec.yaml"),"schema: spec-driven\\nsource_issue: demo\\n");',
            'fs.writeFileSync(p.join(dir,"proposal.md"),"# Proposal: Demo bounded behavior\\n\\n## Root Cause\\n- The bounded behavior requires a deterministic repair path.\\n\\n## Target Paths\\n- `README.md`\\n\\n## Acceptance Criteria\\n- WHEN the bounded behavior is invoked\\n- THEN it returns deterministic output.\\n\\n## Verification Commands\\n- `pnpm test`\\n");',
            'fs.writeFileSync(p.join(dir,"design.md"),"# Design: Demo bounded behavior\\n\\n## Boundaries\\n- Keep the implementation deterministic and isolated.\\n");',
            'fs.writeFileSync(p.join(dir,"tasks.md"),"# Tasks: demo\\n\\n- [ ] Implement deterministic behavior.\\n");',
            'fs.writeFileSync(p.join(dir,"specs","demo","spec.md"),"# Spec: Demo bounded behavior\\n\\n### Scenario: deterministic output\\n- WHEN the bounded behavior is invoked\\n- THEN it returns deterministic output.\\n");',
          ].join(''),
        ];
        const sandboxCmd =
          backend !== 'demo'
            ? [cliPlan.executable, ...cliPlan.args]
            : isAuthorSpec
              ? demoAuthorSpecCommand
              : demoImplementationCommand;

        activeHandle = await sandboxProvider.start({
          attempt: {
            orgId: run.orgId,
            runId: run.id,
            taskId: task.id,
            generation: task.generation,
            leaseEpoch: task.leaseEpoch,
          },
          input: { digest: run.baseSha, uri: `file://${workdir}` },
          toolchain: { imageDigest: config.sandboxImage, language: 'node' },
          network: 'gateway-only',
          limits: {
            cpuMillis: 2000,
            memoryMiB: 1024,
            pidsLimit: 256,
            timeoutSeconds: resolveAgentTimeoutSeconds(task.input.timeoutSeconds),
          },
          command: sandboxCmd,
          env: {
            CI: 'true',
            AIDEVOS_RESERVED_CHANGE_KEY: run.specChangeKey,
            ...cliPlan.env,
          },
          deadline: new Date(Date.now() + resolveAgentTimeoutSeconds(task.input.timeoutSeconds) * 1000).toISOString(),
        });

        const agentRes = await sandboxProvider.observe(activeHandle);
        activeHandle = null;
        if (leaseLost) return { processed: true, nodeKey: task.nodeKey, status: 'failed' };
        if (agentRes.exitCode !== 0 || agentRes.timedOut) {
          throw new Error(
            `Agent sandbox failed (exit=${agentRes.exitCode}, timedOut=${agentRes.timedOut}): ${agentRes.stdout.slice(0, 400)}`,
          );
        }
        agentStdout = agentRes.stdout;
        agentStderr = agentRes.stderr;
      }

      // Strip scratch artifacts BEFORE committing so junk never enters the candidate commit
      await emitWorkerLog(config, claimed, 'agent_completed');
      stripJunkFiles(workdir);
      if (isAuthorSpec) {
        assertAuthorSpecDiffScoped({
          workdir,
          baseSha: run.baseSha,
          reservedChangeKey: run.specChangeKey,
        });
      }

      const dirty = runGit(workdir, ['status', '--porcelain']);
      if (dirty.length > 0) {
        runGit(workdir, ['add', '-A']);
        runGit(workdir, [
          'commit',
          '--no-gpg-sign',
          '-m',
          isAuthorSpec
            ? `docs(${run.specChangeKey}): author OpenSpec`
            : `feat(${run.specChangeKey}): implement OpenSpec`,
        ]);
      }

      const bundlePath =
        objectStore.kind === 'filesystem'
          ? path.join(
              config.objectStoreRoot,
              'bundles',
              `${run.id}-g${run.generation}-e${task.leaseEpoch}.bundle`,
            )
          : path.join(scratchDir, 'candidate.bundle');
      const bundle = exportCleanCandidateBundle({
        workdir,
        baseSha: run.baseSha,
        outputBundlePath: bundlePath,
      });
      const diff = extractCanonicalGitDiff({
        workdir,
        baseSha: run.baseSha,
        headSha: bundle.headSha,
      });

      if (leaseLost) return { processed: true, nodeKey: task.nodeKey, status: 'failed' };

      const uploadedBundle = await uploadCandidateBundle(
        objectStore,
        run.id,
        run.generation,
        bundle.bundlePath,
        {
          orgId: run.orgId,
          taskId: task.id,
          leaseEpoch: task.leaseEpoch,
        },
      );
      if (uploadedBundle.sha256 !== bundle.bundleDigest) {
        throw new Error('Uploaded candidate bundle digest mismatch');
      }

      await fetch(`${config.controlPlaneUrl}/api/v1/worker/complete`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          orgId: run.orgId,
          runId: run.id,
          taskId: task.id,
          generation: task.generation,
          leaseEpoch: task.leaseEpoch,
          leaseOwner: config.workerId,
          status: 'succeeded',
          headSha: bundle.headSha,
          diffSha: diff.diffSha,
          unifiedDiff: diff.unifiedDiff,
          bundleDigest: uploadedBundle.sha256,
          bundleUri: uploadedBundle.uri,
          tokenUsage: extractAgentTokenUsage(agentStdout, agentStderr),
          output: {
            changedFiles: bundle.changedFiles,
            backend: task.input.backend ?? 'demo',
            role: task.input.role ?? 'implement',
          },
        }),
      });

      return { processed: true, nodeKey: task.nodeKey, status: 'succeeded' };
    }

    if (task.kind === 'script') {
      if (task.input.role === 'repro') {
        const sourceRepo = await resolveSourceRepo();

        const reproDir = path.join(scratchDir, 'repro');
        execFileSync(
          'git',
          [
            '-c',
            'safe.directory=*',
            '-c',
            'core.hooksPath=/dev/null',
            'clone',
            '--no-hardlinks',
            sourceRepo,
            reproDir,
          ],
          { stdio: ['ignore', 'pipe', 'pipe'] },
        );
        runGit(reproDir, ['checkout', '--detach', run.baseSha]);
        fs.chmodSync(scratchDir, 0o755);
        makeTreeMode(reproDir, false);

        const commands = task.input.commands ?? [];
        if (commands.length === 0) {
          throw new Error('Reproduction task missing deterministic commands (fail-closed)');
        }
        const expectFailure = task.input.expectFailure ?? true;
        const timeoutSeconds = task.input.timeoutSeconds ?? 300;

        await emitWorkerLog(config, claimed, 'repro_started');
        activeHandle = await sandboxProvider.start({
          attempt: {
            orgId: run.orgId,
            runId: run.id,
            taskId: task.id,
            generation: task.generation,
            leaseEpoch: task.leaseEpoch,
          },
          input: { digest: run.baseSha, uri: `file://${reproDir}` },
          toolchain: { imageDigest: config.sandboxImage, language: 'node' },
          network: 'none',
          readOnlyWorkspace: true,
          limits: {
            cpuMillis: 1000,
            memoryMiB: 512,
            pidsLimit: 128,
            timeoutSeconds,
          },
          command: ['sh', '-c', commands.join(' && ')],
          env: { CI: 'true', NO_COLOR: '1', FORCE_COLOR: '0' },
          deadline: new Date(Date.now() + timeoutSeconds * 1000).toISOString(),
        });

        const res = await sandboxProvider.observe(activeHandle);
        activeHandle = null;
        await emitWorkerLog(config, claimed, 'repro_completed');
        const evaluation = evaluateReproProbeResult({
          exitCode: res.exitCode,
          timedOut: res.timedOut,
          expectFailure,
        });

        if (leaseLost) return { processed: true, nodeKey: task.nodeKey, status: 'failed' };

        const logs = `${res.stdout}\n${res.stderr}`.trim().slice(0, 4000);
        await fetch(`${config.controlPlaneUrl}/api/v1/worker/complete`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            orgId: run.orgId,
            runId: run.id,
            taskId: task.id,
            generation: task.generation,
            leaseEpoch: task.leaseEpoch,
            leaseOwner: config.workerId,
            status: evaluation.passed ? 'succeeded' : 'failed',
            failureCode: evaluation.failureCode,
            exitCode: res.exitCode,
            output: {
              reproVerified: evaluation.reproVerified,
              expectedFailure: expectFailure,
              exitCode: res.exitCode,
              timedOut: res.timedOut,
              commands,
              logs,
            },
          }),
        });

        return {
          processed: true,
          nodeKey: task.nodeKey,
          status: evaluation.passed ? 'succeeded' : 'failed',
        };
      }

      if (task.input.role === 'lint_spec') {
        if (!candidateBundleUri || !run.headSha) {
          throw new Error('Missing candidate bundle URI or headSha for lint_spec');
        }

        const bundlePath = await resolveCandidateBundlePath(
          path.join(scratchDir, 'lint-spec.bundle'),
        );
        const verifyDir = path.join(scratchDir, 'verify');
        execFileSync(
          'git',
          ['-c', 'safe.directory=*', '-c', 'core.hooksPath=/dev/null', 'clone', bundlePath, verifyDir],
          { stdio: ['ignore', 'pipe', 'pipe'] },
        );
        runGit(verifyDir, ['checkout', '--detach', run.headSha]);
        const verifiedDiff = extractCanonicalGitDiff({
          workdir: verifyDir,
          baseSha: run.baseSha,
          headSha: run.headSha,
        });
        if (run.diffSha && verifiedDiff.diffSha !== run.diffSha) {
          throw new Error(
            `Verifier recomputed diff_sha mismatch: ${verifiedDiff.diffSha} !== ${run.diffSha}`,
          );
        }

        fs.chmodSync(scratchDir, 0o755);
        makeTreeMode(verifyDir, false);
        await emitWorkerLog(config, claimed, 'verifier_started');
        activeHandle = await sandboxProvider.start({
          attempt: {
            orgId: run.orgId,
            runId: run.id,
            taskId: task.id,
            generation: task.generation,
            leaseEpoch: task.leaseEpoch,
          },
          input: { digest: verifiedDiff.diffSha, uri: `file://${verifyDir}` },
          toolchain: { imageDigest: config.sandboxImage, language: 'node' },
          network: 'none',
          readOnlyWorkspace: true,
          limits: {
            cpuMillis: 1000,
            memoryMiB: 512,
            pidsLimit: 128,
            timeoutSeconds: task.input.timeoutSeconds ?? 300,
          },
          command: [
            'node',
            '-e',
            'process.exit(require("node:fs").existsSync(".git") ? 0 : 2)',
          ],
          env: { CI: 'true', NO_COLOR: '1', FORCE_COLOR: '0' },
          deadline: new Date(Date.now() + (task.input.timeoutSeconds ?? 300) * 1000).toISOString(),
        });

        const offlineCheck = await sandboxProvider.observe(activeHandle);
        activeHandle = null;
        if (leaseLost) return { processed: true, nodeKey: task.nodeKey, status: 'failed' };
        if (offlineCheck.exitCode !== 0 || offlineCheck.timedOut) {
          throw new Error(
            `Offline lint_spec sandbox failed (exit=${offlineCheck.exitCode}, timedOut=${offlineCheck.timedOut})`,
          );
        }

        const rawDiffZ = runGitBinary(verifyDir, [
          'diff',
          '--raw',
          '-z',
          `${run.baseSha}..${run.headSha}`,
        ]).toString('utf8');
        const issueSnapshot = resolveIssueSnapshot(claimed);
        const upstreamInvestigateOutput = resolveUpstreamInvestigateOutput(claimed);
        const report = await executeLintSpecVerification({
          repoRoot: verifyDir,
          reservedChangeKey: run.specChangeKey,
          baseSha: run.baseSha,
          headSha: run.headSha,
          rawDiffZ,
          rawIssueBody: rawIssueBodyFromInput({
            issueSnapshot,
            rawIssueBody: task.input.rawIssueBody,
          }),
          profile: resolveSpecSlopProfile(
            {
              issueSnapshot,
              rawIssueBody: task.input.rawIssueBody,
              profile: task.input.profile,
              labels: task.input.labels,
            },
            upstreamInvestigateOutput,
          ),
          verificationCommands: task.input.commands ?? [],
          allowedVerificationCommandPrefixes: task.input.allowedVerificationCommandPrefixes,
          existingChangeKeys: task.input.existingChangeKeys ?? [],
        });
        await emitWorkerLog(config, claimed, 'verifier_completed');

        const failedGates = report.gates
          .filter((gate) => !gate.passed)
          .map((gate) => gate.gate)
          .join(',');
        const lintSpec = {
          passed: report.passed,
          exitCode: report.exitCode,
          gates: report.gates,
          violations: report.violations,
        };
        const output = {
          lintSpec,
          gates: report.gates,
          violations: report.violations,
          commands: task.input.commands ?? [],
          logs: JSON.stringify(lintSpec),
          toolchainImage: config.sandboxImage,
          exitCode: report.exitCode,
        };

        await fetch(`${config.controlPlaneUrl}/api/v1/worker/complete`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            orgId: run.orgId,
            runId: run.id,
            taskId: task.id,
            generation: task.generation,
            leaseEpoch: task.leaseEpoch,
            leaseOwner: config.workerId,
            status: report.passed ? 'succeeded' : 'failed',
            failureCode: report.passed
              ? undefined
              : `spec_slop_gate_failed:${failedGates || 'unknown'}`,
            headSha: run.headSha,
            diffSha: verifiedDiff.diffSha,
            exitCode: report.exitCode,
            output,
          }),
        });
        return {
          processed: true,
          nodeKey: task.nodeKey,
          status: report.passed ? 'succeeded' : 'failed',
        };
      }

      if (!candidateBundleUri || !run.headSha) {
        throw new Error('Missing candidate bundle URI or headSha for verification');
      }
      const bundlePath = await resolveCandidateBundlePath(
        path.join(scratchDir, 'verification.bundle'),
      );
      const verifyDir = path.join(scratchDir, 'verify');
      execFileSync('git', ['-c', 'safe.directory=*', '-c', 'core.hooksPath=/dev/null', 'clone', bundlePath, verifyDir], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      runGit(verifyDir, ['checkout', '--detach', run.headSha]);

      // Independently recompute canonical diff_sha from verified checkout (fail-closed)
      const verifiedDiff = extractCanonicalGitDiff({
        workdir: verifyDir,
        baseSha: run.baseSha,
        headSha: run.headSha,
      });
      if (run.diffSha && verifiedDiff.diffSha !== run.diffSha) {
        throw new Error(`Verifier recomputed diff_sha mismatch: ${verifiedDiff.diffSha} !== ${run.diffSha}`);
      }

      // Anti-Reward-Hacking Diff Policy check BEFORE running tests
      const changedFiles = runGit(verifyDir, ['diff', '--name-only', `${run.baseSha}..${run.headSha}`])
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean);

      const policy = evaluateDiffPolicy({
        changedFiles,
        immutablePaths: task.input.immutablePaths,
        allowedWriteGlobs: task.input.allowedWriteGlobs,
      });

      if (!policy.allowed) {
        await fetch(`${config.controlPlaneUrl}/api/v1/worker/complete`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            orgId: run.orgId,
            runId: run.id,
            taskId: task.id,
            generation: task.generation,
            leaseEpoch: task.leaseEpoch,
            leaseOwner: config.workerId,
            status: 'failed',
            failureCode: `policy_denied:${policy.violations[0]?.code ?? 'diff_policy'}`,
            output: { violations: policy.violations },
          }),
        });
        return { processed: true, nodeKey: task.nodeKey, status: 'failed' };
      }

      const declaredTargetPaths = resolveDeclaredTargetPaths({
        verifyDir,
        baseSha: run.baseSha,
        specChangeKey: run.specChangeKey,
        taskTargetPaths: task.input.targetPaths,
      });
      const enforceAntiLaziness = task.input.enforceAntiLaziness === true;
      const hasProductionSourceChanges = changedFiles.some(hasProductionSourceChange);
      const shouldEvaluateAntiLaziness =
        !isComposeDemoVerification({ run, task, project }) &&
        (declaredTargetPaths.length > 0 ||
          enforceAntiLaziness ||
          (changedFiles.length > 0 && hasProductionSourceChanges));

      if (shouldEvaluateAntiLaziness) {
        const antiLaziness = evaluateCodeAntiLaziness({
          changedFiles,
          declaredTargetPaths,
          requireTestsForSourceChanges: true,
        });
        if (!antiLaziness.allowed) {
          const violationLines = antiLaziness.violations.map(
            (violation) =>
              `- ${violation.code}${violation.path ? ` ${violation.path}` : ''}: ${violation.message}`,
          );
          const logs = [
            `Anti-Laziness gate failed for generation g${run.generation}; repair the candidate before generation g${run.generation + 1}.`,
            ...violationLines,
            `Changed files: ${changedFiles.length > 0 ? changedFiles.join(', ') : '(none)'}`,
            `Declared target paths: ${declaredTargetPaths.length > 0 ? declaredTargetPaths.join(', ') : '(none)'}`,
          ].join('\n');

          await fetch(`${config.controlPlaneUrl}/api/v1/worker/complete`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              orgId: run.orgId,
              runId: run.id,
              taskId: task.id,
              generation: task.generation,
              leaseEpoch: task.leaseEpoch,
              leaseOwner: config.workerId,
              status: 'failed',
              failureCode: 'anti_laziness_gate_failed',
              headSha: run.headSha,
              diffSha: verifiedDiff.diffSha,
              exitCode: 1,
              output: {
                commands: task.input.commands ?? [],
                toolchainImage: config.sandboxImage,
                exitCode: 1,
                logs,
                antiLaziness,
                changedFiles,
                declaredTargetPaths,
              },
            }),
          });
          return { processed: true, nodeKey: task.nodeKey, status: 'failed' };
        }
      }

      // Phase 1 hydrate on verifyDir (with --ignore-scripts when ENABLE_CONTAINER_HYDRATE=true)
      // BEFORE mounting read-only into the --network=none verifier container!
      makeTreeMode(verifyDir, true);
      await emitWorkerLog(config, claimed, 'hydrate_started');
      await sandboxProvider.hydrate({
        attempt: {
          orgId: run.orgId,
          runId: run.id,
          taskId: task.id,
          generation: task.generation,
          leaseEpoch: task.leaseEpoch,
        },
        source: { digest: verifiedDiff.diffSha, uri: `file://${verifyDir}` },
        toolchain: { imageDigest: config.sandboxImage, language: 'node' },
        registries: hydrateRegistries,
        deadline: new Date(Date.now() + 300_000).toISOString(),
      });

      // Make verifyDir readable by non-root uid=10001 inside read-only Docker verifier sandbox
      fs.chmodSync(scratchDir, 0o755);
      makeTreeMode(verifyDir, false);

      await emitWorkerLog(config, claimed, 'verifier_started');
      const commands = task.input.commands ?? [];
      if (commands.length === 0) {
        throw new Error('Verification task missing deterministic commands (fail-closed)');
      }
      const shellCmd = commands.join(' && ');
      // Preserve strict :ro mount on candidate checkout while allowing build/test tools (tsc, vite,
      // vitest, pytest, go test) to write ephemeral build outputs into /tmp/verify-work.
      // Symlinks node_modules/.pnpm back to the :ro tree (zero-copy) while reproducing shallow
      // workspace symlinks so monorepo relative links (../../contracts) resolve to built dist/.
      const stageReadOnlyOverlayScript = [
        'const fs=require("fs"),p=require("path");',
        'const src=process.cwd(),dst="/tmp/verify-work";',
        'fs.rmSync(dst,{recursive:true,force:true});',
        'function mirror(s,d,inNm){',
        '  fs.mkdirSync(d,{recursive:true});',
        '  for(const e of fs.readdirSync(s,{withFileTypes:true})){',
        '    if(e.name===".git") continue;',
        '    const sp=p.join(s,e.name),dp=p.join(d,e.name);',
        '    if(e.isSymbolicLink()){fs.symlinkSync(fs.readlinkSync(sp),dp);continue;}',
        '    if(e.isDirectory()){',
        '      if(inNm && (e.name===".pnpm" || e.name===".bin")){fs.symlinkSync(sp,dp);continue;}',
        '      if(inNm && !e.name.startsWith("@")){fs.symlinkSync(sp,dp);continue;}',
        '      mirror(sp,dp,inNm || e.name==="node_modules");',
        '    } else { fs.copyFileSync(sp,dp); }',
        '  }',
        '}',
        'mirror(src,dst,false);',
      ].join('');
      const verifierShellCmd = `if command -v node >/dev/null 2>&1; then node -e '${stageReadOnlyOverlayScript}' && cd /tmp/verify-work; fi && ${shellCmd}`;

      activeHandle = await sandboxProvider.start({
        attempt: {
          orgId: run.orgId,
          runId: run.id,
          taskId: task.id,
          generation: task.generation,
          leaseEpoch: task.leaseEpoch,
        },
        input: { digest: verifiedDiff.diffSha, uri: `file://${verifyDir}` },
        toolchain: { imageDigest: config.sandboxImage, language: 'node' },
        network: 'none',
        limits: {
          cpuMillis: 2000,
          memoryMiB: 1536,
          pidsLimit: 256,
          timeoutSeconds: task.input.timeoutSeconds ?? 300,
        },
        command: ['sh', '-c', verifierShellCmd],
        env: { CI: 'true', NO_COLOR: '1', FORCE_COLOR: '0' },
        deadline: new Date(Date.now() + (task.input.timeoutSeconds ?? 300) * 1000).toISOString(),
      });

      const res = await sandboxProvider.observe(activeHandle);
      activeHandle = null;
      await emitWorkerLog(config, claimed, 'verifier_completed');
      const passed = res.exitCode === 0 && !res.timedOut;

      if (leaseLost) return { processed: true, nodeKey: task.nodeKey, status: 'failed' };

      await fetch(`${config.controlPlaneUrl}/api/v1/worker/complete`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          orgId: run.orgId,
          runId: run.id,
          taskId: task.id,
          generation: task.generation,
          leaseEpoch: task.leaseEpoch,
          leaseOwner: config.workerId,
          status: passed ? 'succeeded' : 'failed',
          failureCode: passed ? undefined : res.timedOut ? 'sandbox_timeout' : `script_exit_${res.exitCode}`,
          headSha: run.headSha,
          diffSha: verifiedDiff.diffSha,
          exitCode: res.exitCode,
          output: {
            commands,
            toolchainImage: config.sandboxImage,
            exitCode: res.exitCode,
            logs: res.stdout.slice(0, 4000),
          },
        }),
      });

      return { processed: true, nodeKey: task.nodeKey, status: passed ? 'succeeded' : 'failed' };
    }

    return { processed: false };
  } catch (err) {
    if (!leaseLost) {
      await fetch(`${config.controlPlaneUrl}/api/v1/worker/complete`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          orgId: run.orgId,
          runId: run.id,
          taskId: task.id,
          generation: task.generation,
          leaseEpoch: task.leaseEpoch,
          leaseOwner: config.workerId,
          status: 'failed',
          failureCode: err instanceof Error ? err.message.slice(0, 120) : 'worker_error',
        }),
      }).catch(() => undefined);
    }
    return { processed: true, nodeKey: task.nodeKey, status: 'failed' };
  } finally {
    clearInterval(hbTimer);
    if (activeHandle) {
      await sandboxProvider.terminate(activeHandle).catch(() => undefined);
    }
    execFileSync('chmod', ['-R', 'u+rwX', scratchDir], {
      stdio: ['ignore', 'ignore', 'ignore'],
    });
    fs.rmSync(scratchDir, { recursive: true, force: true });
  }
}

export function createSandboxProviderFromConfig(config: WorkerRuntimeConfig): SandboxProvider {
  if (config.sandboxProviderKind === 'kubernetes' || config.sandboxProviderKind === 'kata') {
    return new KubernetesJobSandboxProvider({
      namespace: process.env.K8S_NAMESPACE ?? 'aidevos-open',
      workerId: config.workerId,
      runtimeClassName:
        config.sandboxProviderKind === 'kata'
          ? process.env.K8S_RUNTIME_CLASS ?? 'kata'
          : process.env.K8S_RUNTIME_CLASS,
      transport: new K8sHttpApiTransport(),
    });
  }
  return new DockerSandboxProvider({
    workerId: config.workerId,
    gatewayNetworkName: process.env.SANDBOX_GATEWAY_NETWORK ?? 'aidevos_gateway_only',
    sharedVolumeName: process.env.SANDBOX_SHARED_VOLUME,
    workspaceMountRoot: config.workspaceRoot,
  });
}

export async function startWorker(): Promise<void> {
  const config = loadWorkerConfig();
  const provider = createSandboxProviderFromConfig(config);

  await reapOrphanSandboxes(provider, config.workerId, new Set()).catch(() => []);

  console.log(
    `[worker:${config.workerId}] online (provider=${provider.name}, controlPlane=${config.controlPlaneUrl}, image=${config.sandboxImage}, concurrency=${config.concurrency}, lease=${config.leaseSeconds}s)`,
  );

  let inFlight = 0;
  setInterval(() => {
    if (inFlight >= config.concurrency) return;
    inFlight += 1;
    void runWorkerOnce({ config, sandboxProvider: provider })
      .catch(async (err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        console.warn(
          `[worker:${config.workerId}] poll failed; retrying in ${config.pollIntervalMs}ms: ${message}`,
        );
        await new Promise((resolve) => setTimeout(resolve, config.pollIntervalMs));
      })
      .finally(() => {
        inFlight = Math.max(0, inFlight - 1);
      });
  }, config.pollIntervalMs);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await startWorker();
}
