export type ForgeKind = 'github' | 'ghe' | 'gitlab' | 'gitea';

export type CoderBackendName =
  | 'codex'
  | 'claude-code'
  | 'opencode'
  | 'internal-cli'
  | 'acp'
  | 'demo';

export interface BackendCapability {
  id: CoderBackendName;
  label: string;
  supportsWireApi: boolean;
  recommendedModels: string[];
}

export interface GatewayRouteOption {
  id: string;
  protocol: string;
}

export interface RuntimeCapabilities {
  backends: BackendCapability[];
  wireApis: Array<'responses' | 'chat'>;
  defaults: {
    backend: CoderBackendName;
    model: string;
  };
  gateway: {
    configured: boolean;
    reachable: boolean;
    mode: string;
    providers: {
      openai: boolean;
      anthropic: boolean;
    };
    routes: GatewayRouteOption[];
  };
}

export interface Project {
  id: string;
  forgeKind: ForgeKind;
  forgeInstance: string;
  forgeRepoId: string;
  defaultBranch: string;
  forgeSecretRef?: string | null;
  localRepoPath?: string | null;
}

export interface RoutingPreset {
  id: string;
  name: string;
  backend: string;
  model: string;
  reviewerBackend?: string;
  reviewerModel?: string;
  wireApi?: string;
  gatewayRoute?: string;
}

export interface OrgSettingsDocument {
  defaultLocale?: 'en-US' | 'zh-CN';
  defaultBackend?: string;
  defaultModel?: string;
  defaultReviewerModel?: string;
  routingPresets?: RoutingPreset[];
}

export interface UpdateProjectInput {
  forgeKind?: ForgeKind;
  forgeInstance?: string;
  forgeRepoId?: string;
  defaultBranch?: string;
  forgeSecretRef?: string | null;
  secretRef?: string | null;
  localRepoPath?: string | null;
}

export interface ProjectConnectionTestResult {
  ok: boolean;
  latencyMs: number;
  defaultBranch: string;
  headSha?: string | null;
  message: string;
}

export interface ProjectRefsSnapshot {
  projectId: string;
  defaultBranch: string;
  headSha: string | null;
  refs: Array<{ name: string; sha: string } | string>;
}

export type TrackerKind = 'jira' | 'linear' | 'github' | 'gitlab' | 'gitea';

export interface TrackerConnection {
  id: string;
  trackerKind: TrackerKind;
  name: string;
  baseUrl: string;
  secretRef: string;
  config?: Record<string, unknown>;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CreateTrackerConnectionInput {
  trackerKind: TrackerKind;
  name: string;
  baseUrl: string;
  secretRef: string;
  config?: Record<string, unknown>;
  enabled?: boolean;
}

export interface UpdateTrackerConnectionInput {
  trackerKind?: TrackerKind;
  name?: string;
  baseUrl?: string;
  secretRef?: string;
  config?: Record<string, unknown>;
  enabled?: boolean;
}

export interface TrackerConnectionTestResult {
  ok: boolean;
  latencyMs: number;
  message: string;
}

export interface UpdateCapacityPolicyInput {
  maxConcurrentRuns: number;
  maxConcurrentTasks: number;
  maxReworkLoops: number;
  sandboxTimeoutSec: number;
  dailyTokenBudget: number;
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
  enabled?: boolean;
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

export interface ReviewComment {
  id: string;
  runId: string;
  generation: number;
  filePath: string;
  lineNumber: number;
  body: string;
  authorSubject: string;
  createdAt: string;
}

export interface ReviewCommentInput {
  generation?: number;
  filePath: string;
  lineNumber: number;
  body: string;
}

export interface SpecFileEntry {
  path: string;
  content: string;
}

export interface SpecFilesResponse {
  specId: string;
  changeKey: string;
  revision: number;
  files: SpecFileEntry[];
}

export interface CreateTopicIntakeInput {
  title: string;
  body?: string;
  profile?: 'bugfix' | 'feature';
  autoImplRequested?: boolean;
  sourceKind?: TrackerKind;
}

export interface ClarifyIntakeInput {
  answers?: Array<{ question?: string; answer: string }>;
  body?: string;
}

export interface ReviseSpecInput {
  feedback: string;
}

export interface RequestChangesInput {
  expectedGeneration: number;
  expectedHeadSha: string;
  expectedDiffSha: string;
  summary: string;
  comments?: Array<Pick<ReviewCommentInput, 'filePath' | 'lineNumber' | 'body'>>;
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

export type AccountRole = 'owner' | 'maintainer' | 'reviewer' | 'viewer';

export interface UserProfile {
  id: string;
  email: string;
  displayName: string;
  status: 'active' | 'disabled';
  createdAt: string;
  updatedAt: string;
}

export interface AuthIdentity {
  subject: string;
  orgId?: string;
  roles: string[];
  groups?: string[];
}

export interface OrgMembership {
  orgId: string;
  userId: string;
  role: AccountRole;
  createdAt?: string;
  updatedAt?: string;
}

export interface AuthStatusInfo {
  authMode: 'dev' | 'local' | 'oidc';
  setupRequired: boolean;
  authenticated: boolean;
  oidc: {
    verifierConfigured: boolean;
    browserConfigured: boolean;
  };
}

export interface AuthSessionResponse {
  authMode: 'dev' | 'local' | 'oidc';
  user: UserProfile;
  membership: OrgMembership;
  identity: AuthIdentity;
}

export interface AuthMeResponse {
  authMode: 'dev' | 'local' | 'oidc';
  identity: AuthIdentity | null;
  authMethod?: 'session' | 'bearer';
  user?: UserProfile | null;
  membership?: OrgMembership | null;
}

export interface SetupLocalAdminInput {
  displayName: string;
  email: string;
  password: string;
  orgSlug?: string;
  orgId?: string;
}

export interface LoginLocalInput {
  email: string;
  password: string;
  orgId?: string;
}

export interface ApiTokenSummary {
  orgId: string;
  id: string;
  userId: string;
  name: string;
  role: AccountRole;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface CreateApiTokenInput {
  name: string;
  role: AccountRole;
  expiresAt?: string | null;
}

export interface CreatedApiTokenResponse {
  token: string;
  apiToken: ApiTokenSummary;
  warning?: string;
}

export interface OrgMemberEntry {
  orgId: string;
  userId: string;
  role: AccountRole;
  createdAt: string;
  updatedAt: string;
  user: UserProfile | null;
}

export interface AddOrgMemberInput {
  email: string;
  displayName: string;
  password?: string;
  role: AccountRole;
  userId?: string;
}

export interface HealthInfo {
  status: string;
  authMode: string;
  persistence?: string;
  forges?: string[];
}

export interface CapacityPolicy {
  id?: string;
  scope?: string;
  maxConcurrentRuns?: number;
  maxConcurrentTasks?: number;
  maxReworkLoops?: number;
  sandboxTimeoutSec?: number;
  dailyTokenBudget?: number;
}

export interface CapacitySnapshot {
  quotaPolicies: CapacityPolicy[];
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
