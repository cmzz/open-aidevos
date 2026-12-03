export type ForgeKind = 'github' | 'ghe' | 'gitlab' | 'gitea';

export interface Project {
  id: string;
  forgeKind: ForgeKind;
  forgeInstance: string;
  forgeRepoId: string;
  defaultBranch: string;
  localRepoPath?: string;
}

export interface SpecLintIssue {
  severity: string;
  code: string;
  message: string;
}

export interface SpecRevision {
  id: string;
  changeKey: string;
  revision: number;
  state: 'draft' | 'frozen' | 'archived';
  sourceSha: string;
  bundleSha: string;
  title: string;
  targetPaths: string[];
  lint: {
    ready: boolean;
    sizeClass: string;
    issues: SpecLintIssue[];
  };
}

export interface WorkflowNode {
  key: string;
  kind: 'agent' | 'script' | 'human_gate' | 'system';
  label?: string;
  backend?: string;
  command?: string;
}

export interface WorkflowEdge {
  from: string;
  to: string;
  kind: 'success' | 'failure_loop';
  maxLoops?: number;
}

export interface WorkflowTemplate {
  id: string;
  slug: string;
  version: number;
  definitionSha?: string;
  definition: {
    name: string;
    description?: string;
    nodes?: WorkflowNode[];
    edges?: WorkflowEdge[];
    maxRework?: number;
  };
}

export interface RunSummary {
  id: string;
  projectId?: string;
  specChangeKey: string;
  runKind?: string;
  state: string;
  generation: number;
  sourceRef: string;
  baseSha: string;
  headSha: string | null;
  diffSha: string | null;
  initiatedBy?: string;
  createdAt: string;
}

export interface IssueIntake {
  id: string;
  issueNumber: string;
  sourceKind?: string;
  issueUrl: string | null;
  title: string;
  reservedChangeKey: string;
  profile: string;
  phase: string;
  clarificationsLeft?: number;
  autoImplRequested: boolean;
  metadata?: Record<string, unknown>;
}

export interface EvidenceRecord {
  id: string;
  kind: string;
  slot: string;
  headSha: string | null;
  diffSha: string | null;
  objectSha: string;
  envelope?: { alg: string; keyId: string; signature: string };
  payload?: Record<string, unknown>;
}

export interface DiffLine {
  kind: 'context' | 'add' | 'del';
  content: string;
}

export interface ParsedDiffFile {
  oldPath: string;
  newPath: string;
  additions: number;
  deletions: number;
  hunks: Array<{ header: string; lines: Array<DiffLine | string> }>;
}

export interface EvidenceTask {
  id: string;
  nodeKey: string;
  kind: string;
  state: string;
  failureCode: string | null;
  leaseOwner?: string | null;
  leaseEpoch?: number;
}

export interface EvidenceResponse {
  run: RunSummary;
  availableGenerations?: number[];
  tasks: EvidenceTask[];
  evidence: EvidenceRecord[];
  parsedDiff: ParsedDiffFile[];
  pullRequest: { externalId: string | null; url: string | null; state: string; headSha: string } | null;
  auditEvents: Array<{ id: number; eventType: string; actorSubject: string; createdAt: string }>;
}

export interface LiveLogEntry {
  runId: string;
  stage: string;
  timestamp: string;
  chunk: string;
}

export interface OverlapPreview {
  conflictCount: number;
  conflicts: Array<{ changeA: string; changeB: string; sharedPaths: string[] }>;
  waves: Array<{ waveIndex: number; changeKeys: string[] }>;
}

export interface CompiledIssueDraft {
  changeKey: string;
  idempotencyKey: string;
  files: Record<string, string>;
  lint: {
    ready: boolean;
    sizeClass: string;
    issues: SpecLintIssue[];
  };
}

export interface AuthInfo {
  authMode: 'dev' | 'oidc' | string;
  subject: string;
  orgId?: string;
  roles: string[];
  authenticated: boolean;
}

export interface HealthInfo {
  status: string;
  authMode: string;
  persistence?: string;
  forges?: string[];
}

export interface CapacitySnapshot {
  quotaPolicies: Array<{
    id?: string;
    scope?: string;
    maxConcurrentRuns?: number;
    maxConcurrentTasks?: number;
    maxReworkLoops?: number;
    sandboxTimeoutSec?: number;
  }>;
  activeRuns: number;
  queuedRuns: number;
  activeLocks: Array<{
    lockKey: string;
    runId: string;
    taskId?: string;
    leaseEpoch?: number;
    leaseUntil?: string;
  }>;
}
