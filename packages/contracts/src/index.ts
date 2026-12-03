import { z } from 'zod';

export const GitOidSchema = z
  .string()
  .regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/, 'Must be a full 40-char SHA-1 or 64-char SHA-256 Git OID');

export const Sha256HexSchema = z
  .string()
  .regex(/^[0-9a-f]{64}$/, 'Must be a 64-char lowercase SHA-256 hex digest');

export const ForgeKindSchema = z.enum(['github', 'ghe', 'gitlab', 'gitea']);
export type ForgeKind = z.infer<typeof ForgeKindSchema>;

export const SpecStateSchema = z.enum(['draft', 'frozen', 'archived']);
export type SpecState = z.infer<typeof SpecStateSchema>;

export const RunStateSchema = z.enum([
  'queued',
  'running',
  'awaiting_review',
  'publishing',
  'published',
  'failed',
  'cancelled',
]);
export type RunState = z.infer<typeof RunStateSchema>;

export const TaskKindSchema = z.enum(['agent', 'script', 'human_gate', 'system']);
export type TaskKind = z.infer<typeof TaskKindSchema>;

export const TaskStateSchema = z.enum([
  'waiting',
  'ready',
  'leased',
  'running',
  'blocked',
  'succeeded',
  'failed',
  'cancelled',
]);
export type TaskState = z.infer<typeof TaskStateSchema>;

export const EdgeKindSchema = z.enum(['success', 'failure_loop']);
export type EdgeKind = z.infer<typeof EdgeKindSchema>;

export const EvidenceKindSchema = z.enum([
  'candidate',
  'verification',
  'approval',
  'attestation',
  'log',
]);
export type EvidenceKind = z.infer<typeof EvidenceKindSchema>;

export const PrStateSchema = z.enum([
  'intent',
  'reconciling',
  'open',
  'stale',
  'closed',
  'merged',
]);
export type PrState = z.infer<typeof PrStateSchema>;

export const FailureClassSchema = z.enum([
  'infra_retryable',
  'verification_failed',
  'policy_denied',
  'approval_required',
]);
export type FailureClass = z.infer<typeof FailureClassSchema>;

export function classifyFailureCode(code?: string): FailureClass {
  const normalized = (code ?? 'verification_failed').toLowerCase();

  if (
    normalized.includes('timeout') ||
    normalized.includes('429') ||
    normalized.includes('503') ||
    normalized.includes('502') ||
    normalized.includes('sandbox_start') ||
    normalized.includes('network_transient')
  ) {
    return 'infra_retryable';
  }

  if (
    normalized.includes('approval') ||
    normalized.includes('permission_required') ||
    normalized.includes('human_gate')
  ) {
    return 'approval_required';
  }

  if (
    normalized.includes('policy') ||
    normalized.includes('tamper') ||
    normalized.includes('signature') ||
    normalized.includes('quota') ||
    normalized.includes('immutable_path')
  ) {
    return 'policy_denied';
  }

  return 'verification_failed';
}

export const SopNodeSchema = z.object({
  key: z.string().min(1).max(64).regex(/^[a-z0-9_-]+$/),
  kind: TaskKindSchema,
  role: z
    .enum(['investigate', 'repro', 'author_spec', 'lint_spec', 'implement', 'verify', 'cross_review'])
    .optional(),
  skipHydrate: z.boolean().optional(),
  backend: z.enum(['claude-code', 'codex', 'opencode', 'internal-cli', 'acp', 'demo']).optional(),
  modelRoute: z.string().min(1).optional(),
  network: z.enum(['none', 'gateway-only']).optional(),
  commands: z.array(z.string().min(1)).optional(),
  immutablePaths: z.array(z.string().min(1)).optional(),
  allowedWriteGlobs: z.array(z.string().min(1)).optional(),
  approverPolicy: z.string().min(1).optional(),
  action: z.enum(['publish_pr', 'collect_candidate']).optional(),
  readOnly: z.boolean().optional(),
  expectFailure: z.boolean().optional(),
  timeoutSeconds: z.number().int().positive().max(7200).optional(),
  resourceLocks: z.array(z.string().min(1)).optional(),
});
export type SopNode = z.infer<typeof SopNodeSchema>;

export const SopEdgeSchema = z
  .object({
    from: z.string().min(1),
    to: z.string().min(1),
    kind: EdgeKindSchema,
    maxLoops: z.number().int().min(0).max(5).default(0),
  })
  .refine((e) => e.from !== e.to, { message: 'Self-loops are forbidden' })
  .refine(
    (e) => (e.kind === 'success' && e.maxLoops === 0) || (e.kind === 'failure_loop' && e.maxLoops > 0),
    { message: 'success edges must have maxLoops=0; failure_loop edges must have maxLoops > 0' },
  );
export type SopEdge = z.infer<typeof SopEdgeSchema>;

export const WorkflowDefinitionSchema = z.object({
  slug: z.string().min(1).max(64).regex(/^[a-z0-9-]+$/),
  version: z.number().int().positive(),
  name: z.string().min(1).max(120),
  description: z.string().max(500).optional(),
  nodes: z.array(SopNodeSchema).min(1).max(32),
  edges: z.array(SopEdgeSchema).min(1).max(64),
});
export type WorkflowDefinition = z.infer<typeof WorkflowDefinitionSchema>;

export const ProductRepoRoleSchema = z.enum([
  'api-contract',
  'backend',
  'frontend',
  'mobile',
  'infra',
  'shared-lib',
  'monorepo',
]);
export type ProductRepoRole = z.infer<typeof ProductRepoRoleSchema>;

export const ProductContractKindSchema = z.enum([
  'openapi',
  'protobuf',
  'ts-types',
  'schema',
  'sdk',
  'api',
  'infra',
]);
export type ProductContractKind = z.infer<typeof ProductContractKindSchema>;

export const ProductVersionPolicySchema = z.record(z.string(), z.unknown());
export type ProductVersionPolicy = z.infer<typeof ProductVersionPolicySchema>;

const ProductSlugSchema = z
  .string()
  .min(1)
  .max(63)
  .regex(/^[a-z0-9][a-z0-9-]{0,62}$/);

const ProductNameSchema = z.string().trim().min(1).max(200);
const ProductIdSchema = z.string().min(1);
const ProductTimestampSchema = z.string().min(1);
const ProductSettingsSchema = z.record(z.string(), z.unknown());
const ProductContractPathsSchema = z.array(z.string().min(1)).max(128);

export const ProductSchema = z.object({
  orgId: ProductIdSchema,
  id: ProductIdSchema,
  slug: ProductSlugSchema,
  name: ProductNameSchema,
  businessLine: z.string().max(200),
  versionPolicy: ProductVersionPolicySchema,
  settings: ProductSettingsSchema,
  archived: z.boolean(),
  createdAt: ProductTimestampSchema,
  updatedAt: ProductTimestampSchema,
});
export type Product = z.infer<typeof ProductSchema>;

export const CreateProductInputSchema = z.object({
  orgId: ProductIdSchema,
  id: ProductIdSchema.optional(),
  slug: ProductSlugSchema,
  name: ProductNameSchema,
  businessLine: z.string().max(200).optional(),
  versionPolicy: ProductVersionPolicySchema.optional(),
  settings: ProductSettingsSchema.optional(),
});
export type CreateProductInput = z.infer<typeof CreateProductInputSchema>;

export const UpdateProductInputSchema = z.object({
  orgId: ProductIdSchema,
  productId: ProductIdSchema,
  slug: ProductSlugSchema.optional(),
  name: ProductNameSchema.optional(),
  businessLine: z.string().max(200).optional(),
  versionPolicy: ProductVersionPolicySchema.optional(),
  settings: ProductSettingsSchema.optional(),
  archived: z.boolean().optional(),
});
export type UpdateProductInput = z.infer<typeof UpdateProductInputSchema>;

export const ProductMemberSchema = z.object({
  orgId: ProductIdSchema,
  productId: ProductIdSchema,
  projectId: ProductIdSchema,
  repoRole: ProductRepoRoleSchema,
  contractPaths: ProductContractPathsSchema,
  defaultWorkflowSlug: z.string().min(1).max(64).nullable(),
  createdAt: ProductTimestampSchema,
});
export type ProductMember = z.infer<typeof ProductMemberSchema>;

export const UpsertProductMemberInputSchema = z.object({
  orgId: ProductIdSchema,
  productId: ProductIdSchema,
  projectId: ProductIdSchema,
  repoRole: ProductRepoRoleSchema,
  contractPaths: ProductContractPathsSchema.optional(),
  defaultWorkflowSlug: z.string().min(1).max(64).nullable().optional(),
});
export type UpsertProductMemberInput = z.infer<typeof UpsertProductMemberInputSchema>;

export const ProductRepoEdgeSchema = z.object({
  orgId: ProductIdSchema,
  productId: ProductIdSchema,
  upstreamProjectId: ProductIdSchema,
  downstreamProjectId: ProductIdSchema,
  contractKind: ProductContractKindSchema,
  createdAt: ProductTimestampSchema,
});
export type ProductRepoEdge = z.infer<typeof ProductRepoEdgeSchema>;

export const ProductRepoEdgeInputSchema = ProductRepoEdgeSchema.omit({
  orgId: true,
  productId: true,
  createdAt: true,
});
export type ProductRepoEdgeInput = z.infer<typeof ProductRepoEdgeInputSchema>;

export const ProductTopologySchema = z.object({
  product: ProductSchema,
  members: z.array(ProductMemberSchema),
  edges: z.array(ProductRepoEdgeSchema),
  waves: z.array(z.array(ProductIdSchema)),
});
export type ProductTopology = z.infer<typeof ProductTopologySchema>;

export interface BlobRef {
  digest: string;
  uri: string;
}

export interface RepoRef {
  forgeKind: ForgeKind;
  instance: string;
  id: string;
}

export interface AttemptRef {
  orgId: string;
  runId: string;
  taskId: string;
  generation: number;
  leaseEpoch: number;
}

export interface ForgeCapabilities {
  supportsMergeQueue: boolean;
  supportsExactShaCheck: boolean;
  supportsDraftReviews: boolean;
  reviewTerm: 'PR' | 'MR';
  supportsIssueAuthorAssociation?: boolean;
  supportsHeadBoundReviewApproval?: boolean;
  supportsProtectedLandingProof?: boolean;
}

export type ForgeActorType = 'human' | 'app' | 'bot' | 'unknown';

export type ForgeActorPermission =
  | 'admin'
  | 'maintain'
  | 'write'
  | 'triage'
  | 'read'
  | 'none'
  | 'unknown';

export interface ForgeActor {
  login: string;
  id?: string | number;
  actorType: ForgeActorType;
}

export interface ForgeActorAccess extends ForgeActor {
  permission: ForgeActorPermission;
}

export interface ForgeIssue {
  id?: string;
  number: string;
  title: string;
  body: string;
  state: 'open' | 'closed';
  author: ForgeActor;
  labels: string[];
  url: string;
  createdAt: string;
  updatedAt: string;
  closedAt?: string;
  authorAssociation?: string;
}

export interface ForgeIssueComment {
  id: string;
  body: string;
  author: ForgeActor;
  url: string;
  createdAt: string;
  updatedAt: string;
  authorAssociation?: string;
}

export interface ForgeReviewDetail {
  id: string;
  title: string;
  body: string;
  state: 'open' | 'closed' | 'merged';
  draft: boolean;
  author: ForgeActor;
  headSha: string;
  sourceRef: string;
  targetRef: string;
  url: string;
  createdAt: string;
  updatedAt: string;
}

export interface ForgeReviewThread {
  id: string;
  body: string;
  author: ForgeActor;
  path?: string;
  line?: number;
  side?: 'LEFT' | 'RIGHT';
  resolved?: boolean;
  url?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface ForgeIssueReference {
  repo: RepoRef;
  issueNumber: string;
}

export interface UpsertIssueCommentInput extends ForgeIssueReference {
  markerKey: string;
  body: string;
}

export interface SetIssueLabelsInput extends ForgeIssueReference {
  labels: string[];
}

export interface ForgeReviewReference {
  repo: RepoRef;
  reviewId: string;
  expectedHeadSha: string;
}

export interface CredentialHandle {
  handleId: string;
  scope: 'clone' | 'push' | 'checks' | 'merge';
  expiresAt: string;
  token: string;
}

export interface ReviewIntent {
  operationKey: string;
  repo: RepoRef;
  sourceRef: string;
  targetRef: string;
  expectedHeadSha: string;
  title: string;
  body: string;
  draft?: boolean;
}

export interface ReviewResult {
  id: string;
  url: string;
  sourceRef: string;
  targetRef: string;
  headSha: string;
  state: 'open' | 'closed' | 'merged';
}

export interface ExactShaCheck {
  repo: RepoRef;
  headSha: string;
  name: string;
  status: 'queued' | 'in_progress' | 'completed';
  conclusion?: 'success' | 'failure' | 'neutral';
  summary: string;
  detailsUrl?: string;
}

export interface MergeIntent {
  repo: RepoRef;
  reviewId: string;
  expectedHeadSha: string;
  expectedBaseSha?: string;
  strategy: 'merge_queue' | 'merge_train' | 'squash' | 'merge';
}

export interface RawWebhook {
  headers: Record<string, string | undefined>;
  rawBody: string;
  secret: string;
}

export interface ForgeEvent {
  deliveryId: string;
  forgeKind: ForgeKind;
  instance: string;
  repoId: string;
  type:
    | 'review_updated'
    | 'review_merged'
    | 'review_closed'
    | 'issue_opened'
    | 'issue_labeled'
    | 'issue_comment_created'
    | 'review_submitted'
    | 'review_comment_created'
    | 'push'
    | 'unknown';
  reviewId?: string;
  headSha?: string;
  targetRef?: string;
  changedPaths?: string[];
  actor?: ForgeActor;
  payloadSha?: string;
  issueNumber?: string;
  commentId?: string;
  commentBody?: string;
  labelName?: string;
  reviewState?: string;
}

export interface GitForgeAdapter {
  readonly kind: ForgeKind;
  capabilities(repo: RepoRef): Promise<ForgeCapabilities>;
  grant(
    repo: RepoRef,
    scope: 'clone' | 'push' | 'checks' | 'merge',
    ttlSeconds: number,
  ): Promise<CredentialHandle>;
  readRef(repo: RepoRef, ref: string): Promise<string | null>;
  pushExact(input: {
    repo: RepoRef;
    ref: string;
    expected: string | null;
    head: string;
    candidate: BlobRef;
    credential: CredentialHandle;
  }): Promise<void>;
  upsertReview(intent: ReviewIntent): Promise<ReviewResult>;
  writeCheck(input: ExactShaCheck): Promise<void>;
  enqueueMerge(input: MergeIntent): Promise<void>;
  verifyAndNormalizeWebhook(raw: RawWebhook): Promise<ForgeEvent>;
  readIssue?(repo: RepoRef, issueNumber: string): Promise<ForgeIssue>;
  listIssueComments?(repo: RepoRef, issueNumber: string): Promise<ForgeIssueComment[]>;
  readActorAccess?(repo: RepoRef, actor: ForgeActor | string): Promise<ForgeActorAccess>;
  upsertIssueComment?(input: UpsertIssueCommentInput): Promise<ForgeIssueComment>;
  setLabels?(input: SetIssueLabelsInput): Promise<void>;
  readReview?(repo: RepoRef, reviewId: string): Promise<ForgeReviewDetail>;
  listReviewThreads?(repo: RepoRef, reviewId: string): Promise<ForgeReviewThread[]>;
  closeReview?(input: ForgeReviewReference): Promise<void>;
  markReviewReady?(input: ForgeReviewReference): Promise<void>;
}

export type CoderBackendName =
  | 'claude-code'
  | 'codex'
  | 'opencode'
  | 'internal-cli'
  | 'acp'
  | 'demo';

export interface CoderCapabilities {
  backend: CoderBackendName;
  supportsReadOnly: boolean;
  supportsStructuredStream: boolean;
  supportsCustomGateway: boolean;
}

export interface CoderEvent {
  seq: number;
  timestamp: string;
  type: 'progress' | 'tool_call' | 'diagnostic' | 'permission_required' | 'usage';
  message: string;
  data?: Record<string, unknown>;
}

export interface CoderExit {
  outcome: 'completed' | 'failed' | 'approval_required' | 'cancelled' | 'timed_out';
  exitCode: number | null;
  summary: string;
  usage?: {
    inputTokens: number;
    outputTokens: number;
  };
}

export interface CoderBackendAdapter {
  readonly name: CoderBackendName;
  capabilities(): CoderCapabilities;
  invoke(input: {
    spec: BlobRef;
    workdir: string;
    modelRoute: string;
    readOnly: boolean;
    env: Record<string, string>;
    deadline: string;
    signal: AbortSignal;
  }): {
    events: AsyncIterable<CoderEvent>;
    result: Promise<CoderExit>;
  };
}

export type GatewayAuth =
  | { kind: 'oidc'; audience: string; issuer: string }
  | { kind: 'api_key'; secretRef: string }
  | { kind: 'headers'; headers: Record<string, string> };

export interface LLMGatewayConfig {
  endpoint: string;
  protocol: 'openai-compatible' | 'anthropic-compatible' | 'internal';
  models: Record<string, string>;
  auth: GatewayAuth;
  caBundleMount?: string;
  proxy?: { url: string; noProxy: string[]; authRef?: string };
  network: 'private' | 'air_gapped';
}

export interface ResourceLimits {
  cpuMillis: number;
  memoryMiB: number;
  pidsLimit: number;
  timeoutSeconds: number;
}

export interface ToolchainRef {
  imageDigest: string;
  language: 'node' | 'python' | 'go' | 'jvm' | 'rust' | 'custom';
}

export interface RegistryRef {
  ecosystem: 'npm' | 'pypi' | 'maven' | 'go' | 'cargo';
  url: string;
  caBundleMount?: string;
}

export interface SandboxHandle {
  sandboxId: string;
  provider: 'docker' | 'kubernetes' | 'kata' | 'firecracker';
  attemptKey: string;
  startedAt: string;
}

export interface SandboxResult {
  exitCode: number;
  timedOut: boolean;
  stdout: string;
  stderr: string;
  outputBundle?: BlobRef;
}

export interface SandboxProvider {
  readonly name: SandboxHandle['provider'];
  hydrate(input: {
    attempt: AttemptRef;
    source: BlobRef;
    toolchain: ToolchainRef;
    registries: readonly RegistryRef[];
    deadline: string;
  }): Promise<BlobRef>;
  start(input: {
    attempt: AttemptRef;
    input: BlobRef;
    toolchain: ToolchainRef;
    network: 'none' | 'gateway-only';
    readOnlyWorkspace?: boolean;
    limits: ResourceLimits;
    command: string[];
    env: Record<string, string>;
    deadline: string;
  }): Promise<SandboxHandle>;
  observe(handle: SandboxHandle): Promise<SandboxResult>;
  listManaged(scope: { workerId: string }): AsyncIterable<SandboxHandle>;
  terminate(handle: SandboxHandle): Promise<void>;
}

export interface AttestationPayload {
  orgId: string;
  projectId: string;
  runId: string;
  generation: number;
  specDigest: string;
  templateDigest: string;
  policyDigest: string;
  baseSha: string;
  headSha: string;
  diffSha: string;
  candidateBundleDigest: string;
  toolchainDigest: string;
  gateReports: Array<{
    nodeKey: string;
    exitCode: number;
    reportDigest: string;
  }>;
  approvalEvidenceIds: string[];
}

export interface SignatureEnvelope {
  version: 1;
  alg: 'HMAC-SHA256' | 'ECDSA-P256-SHA256';
  keyId: string;
  signature: string;
}

export interface Attestor {
  sign(payload: AttestationPayload): Promise<SignatureEnvelope>;
  verify(payload: AttestationPayload, envelope: SignatureEnvelope): Promise<boolean>;
}
