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

export interface InboxTriageItem {
  id: string;
  kind: 'defect' | 'requirement_confirmation';
  priority: 'P0' | 'P1' | 'P2' | 'P3';
  title: string;
  subtitle: string;
  productId: string;
  productName: string;
  requirementSlug: string;
  requirementTitle: string;
  defectId?: string;
  snapshotId?: string;
  versionLabel?: string | null;
  recommendedProjectId: string | null;
  recommendedRole: string | null;
  duplicateHint: string | null;
  createdAt: string;
}

export interface InboxTriageResponse {
  items: InboxTriageItem[];
  summary: {
    openDefects: number;
    pendingConfirmations: number;
    total: number;
  };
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
  selectedGeneration?: number;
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
  authMethod?: 'session' | 'bearer' | 'pat' | 'oidc' | 'dev';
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
  dailyTokensUsed?: number;
  activeLocks: Array<{
    lockKey: string;
    runId: string;
    taskId?: string;
    leaseEpoch?: number;
    leaseUntil?: string;
  }>;
}

export type ProductRepoRole =
  | 'api-contract'
  | 'backend'
  | 'frontend'
  | 'mobile'
  | 'infra'
  | 'shared-lib'
  | 'monorepo';

export type ProductContractKind =
  | 'openapi'
  | 'protobuf'
  | 'ts-types'
  | 'schema'
  | 'sdk'
  | 'api'
  | 'infra';

export interface Product {
  orgId: string;
  id: string;
  slug: string;
  name: string;
  businessLine: string;
  versionPolicy: Record<string, unknown>;
  settings: Record<string, unknown>;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
  memberCount?: number;
}

export interface ProductProject {
  orgId: string;
  productId: string;
  projectId: string;
  repoRole: ProductRepoRole;
  contractPaths: string[];
  defaultWorkflowSlug: string | null;
  createdAt: string;
}

export interface ProductRepoEdge {
  orgId: string;
  productId: string;
  upstreamProjectId: string;
  downstreamProjectId: string;
  contractKind: ProductContractKind;
  createdAt: string;
}

export interface ProductRepoEdgeInput {
  upstreamProjectId: string;
  downstreamProjectId: string;
  contractKind: ProductContractKind;
}

export interface ProductTopology {
  product: Product;
  members: ProductProject[];
  edges: ProductRepoEdge[];
  waves: string[][];
}

export interface CreateProductInput {
  slug: string;
  name: string;
  businessLine?: string;
  versionPolicy?: Record<string, unknown>;
  settings?: Record<string, unknown>;
}

export interface UpdateProductInput {
  slug?: string;
  name?: string;
  businessLine?: string;
  versionPolicy?: Record<string, unknown>;
  settings?: Record<string, unknown>;
  archived?: boolean;
}

export interface UpsertProductProjectInput {
  repoRole: ProductRepoRole;
  contractPaths?: string[];
  defaultWorkflowSlug?: string | null;
}

export type RequirementStatus =
  | 'draft'
  | 'in_review'
  | 'confirmed'
  | 'in_delivery'
  | 'delivered'
  | 'archived';

export type RequirementPriority = 'P0' | 'P1' | 'P2' | 'P3';

export type RequirementDefectStatus = 'open' | 'in_progress' | 'resolved' | 'closed';

export type RequirementCommentTargetKind = 'snapshot_section' | 'defect';

export interface RequirementSummary {
  orgId: string;
  productId: string;
  id: string;
  slug: string;
  status: RequirementStatus;
  latestVersionLabel: string | null;
  latestSnapshotId: string | null;
  confirmedSnapshotId: string | null;
  archived: boolean;
  notes: string;
  module: string;
  businessTags: string[];
  createdAt: string;
  updatedAt: string;
}

export interface RequirementAttachment {
  id: string;
  objectUri?: string;
  sha256: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
}

export interface RequirementSnapshotFile {
  path: string;
  objectUri: string;
  sha256: string;
  contentType: string;
  sizeBytes: number;
}

export interface RequirementSnapshot {
  orgId: string;
  requirementId: string;
  id: string;
  requestId: string;
  versionLabel: string;
  baseSnapshotId: string | null;
  snapshotSha: string;
  manifestUri: string;
  aiContextUri: string;
  entryPrdPath: string;
  entryDemoPath: string;
  filesManifest: RequirementSnapshotFile[];
  changeSummary: string;
  changeReason: string;
  source: 'cli' | 'web' | 'api' | 'import';
  warnings: Array<Record<string, unknown>>;
  changedSections: Array<Record<string, unknown>>;
  submittedByUserId: string;
  createdAt: string;
}

export interface RequirementConfirmation {
  orgId: string;
  id: string;
  snapshotId: string;
  snapshotSha: string;
  actorUserId: string;
  createdAt: string;
}

export interface RequirementComment {
  orgId: string;
  id: string;
  targetKind: RequirementCommentTargetKind;
  snapshotId: string | null;
  requirementId: string;
  defectId: string | null;
  parentId: string | null;
  documentPath: string;
  sectionAnchor: string;
  sectionTitle: string;
  quote: string;
  body: string;
  attachments: RequirementAttachment[];
  resolved: boolean;
  resolvedByUserId: string | null;
  resolvedAt: string | null;
  authorUserId: string;
  editedAt: string | null;
  createdAt: string;
}

export interface RequirementDefect {
  orgId: string;
  requirementId: string;
  id: string;
  snapshotId: string | null;
  title: string;
  description: string;
  priority: RequirementPriority;
  status: RequirementDefectStatus;
  attachments: RequirementAttachment[];
  linkedIssueIntakeId: string | null;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
  comments?: RequirementComment[];
}

export interface RequirementDemoAsset {
  path: string;
  name: string;
  kind: 'b_end' | 'c_end' | 'html';
  previewUrl: string | null;
}

export interface RequirementDetail {
  requirement: RequirementSummary;
  activeSnapshot: RequirementSnapshot | null;
  snapshots: RequirementSnapshot[];
  confirmations: RequirementConfirmation[];
  comments: RequirementComment[];
  defects: RequirementDefect[];
  documents: {
    prd: string;
    solution: string;
    aiContext: string;
  };
  demos: RequirementDemoAsset[];
  latestPrdMarkdown: string;
  latestSections: Array<{ anchor: string; title: string; level: number }>;
}

export interface ListRequirementsOptions {
  includeArchived?: boolean;
  productId?: string;
  status?: RequirementStatus;
  reviewStatus?: 'confirmed' | 'pending';
  q?: string;
}

export interface UpdateRequirementInput {
  status?: RequirementStatus;
  notes?: string;
  module?: string;
  archived?: boolean;
}

export interface RequirementPackageFileInput {
  path: string;
  kind?: 'prd' | 'demo_html';
  contentUtf8?: string;
  contentBase64?: string;
  contentType?: string;
}

export interface RequirementPackageInput {
  productId: string;
  slug: string;
  title: string;
  versionLabel: string;
  requestId: string;
  entryPrdPath: string;
  entryDemoPath?: string;
  aiContextPath?: string;
  changeSummary?: string;
  changeReason?: string;
  source?: 'cli' | 'web' | 'api' | 'import';
  files: RequirementPackageFileInput[];
}

export interface RequirementValidationIssue {
  message: string;
  [key: string]: unknown;
}

export interface RequirementValidationResult {
  ok: boolean;
  versionLabel?: string;
  snapshotSha?: string;
  totalBytes?: number;
  errors: RequirementValidationIssue[];
  fixes: RequirementValidationIssue[];
  warnings: RequirementValidationIssue[];
  changedSections?: Array<Record<string, unknown>>;
}

export interface RequirementRevisionInput {
  baseSnapshotId?: string;
  versionLabel?: string;
  requestId?: string;
  changeSummary?: string;
  changeReason?: string;
  edits: Partial<Record<'prd' | 'solution' | 'aiContext', string>>;
}

export interface RequirementCapabilityToken {
  token: string;
  expiresAt: string;
  contextUrl?: string;
  previewUrl?: string;
}

export interface CreateRequirementCommentInput {
  targetKind?: RequirementCommentTargetKind;
  snapshotId?: string | null;
  defectId?: string | null;
  parentId?: string | null;
  documentPath?: string;
  sectionAnchor?: string;
  sectionTitle?: string;
  quote?: string;
  body: string;
  attachments?: Array<{ filename: string; contentBase64: string }>;
}

export interface UpdateRequirementCommentInput {
  body?: string;
  resolved?: boolean;
}

export interface CreateRequirementDefectInput {
  title: string;
  description?: string;
  priority?: RequirementPriority;
  status?: RequirementDefectStatus;
  snapshotId?: string | null;
  linkedIssueIntakeId?: string | null;
}

export interface UpdateRequirementDefectInput {
  title?: string;
  description?: string;
  priority?: RequirementPriority;
  status?: RequirementDefectStatus;
  linkedIssueIntakeId?: string | null;
}

export interface DefectAttachmentInput {
  filename: string;
  contentBase64: string;
}

export interface RequirementPackagePublishResult {
  ok: boolean;
  replayed?: boolean;
  requirement: RequirementSummary;
  snapshot: RequirementSnapshot;
  fixes?: RequirementValidationIssue[];
  warnings?: RequirementValidationIssue[];
}

export interface DefectBugfixDispatchResult {
  ok: boolean;
  plan: DeliveryPlan;
  items: DeliveryPlanItem[];
  dispatchedItemIds: string[];
  errors: DeliveryPlanAdvanceResult['errors'];
  defect: RequirementDefect;
  targetMember: ProductProject;
}

export type DeliveryPlanUnlockMode = 'on_pr_merged' | 'on_pr_attested';

export type DeliveryPlanState =
  | 'draft'
  | 'running'
  | 'awaiting_merge'
  | 'completed'
  | 'partial_failed'
  | 'upstream_stale'
  | 'cancelled';

export type DeliveryPlanItemState =
  | 'pending_upstream'
  | 'spec_authoring'
  | 'spec_pr_open'
  | 'spec_ready'
  | 'impl_running'
  | 'pr_open'
  | 'merged'
  | 'failed'
  | 'upstream_stale'
  | 'cancelled';

export interface DeliveryPlan {
  orgId: string;
  id: string;
  productId: string;
  requirementId: string;
  snapshotId: string;
  snapshotSha: string;
  unlockMode: DeliveryPlanUnlockMode;
  state: DeliveryPlanState;
  initiatedByUserId: string;
  createdAt: string;
  updatedAt: string;
}

export interface DeliveryPlanItem {
  orgId: string;
  id: string;
  planId: string;
  projectId: string;
  repoRole: string;
  waveIndex: number;
  dependsOnItemIds: string[];
  pinnedUpstreamRefs: Array<Record<string, unknown>>;
  issueIntakeId: string | null;
  specId: string | null;
  implRunId: string | null;
  state: DeliveryPlanItemState;
  createdAt: string;
  updatedAt: string;
}

export interface DeliveryPlanWithItems {
  plan: DeliveryPlan;
  items: DeliveryPlanItem[];
}

export interface CreateDeliveryPlanInput {
  productId: string;
  requirementId: string;
  snapshotId: string;
  projectIds?: string[];
  unlockMode?: DeliveryPlanUnlockMode;
}

export interface DeliveryPlanAdvanceResult extends DeliveryPlanWithItems {
  dispatchedItemIds: string[];
  errors: Array<{ itemId: string; message: string }>;
}
