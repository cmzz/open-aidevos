import type {
  AddOrgMemberInput,
  ApiTokenSummary,
  AuthMeResponse,
  AuthSessionResponse,
  AuthStatusInfo,
  CapacityPolicy,
  CapacitySnapshot,
  ClarifyIntakeInput,
  CompiledIssueDraft,
  CreateApiTokenInput,
  CreateTopicIntakeInput,
  CreateTrackerConnectionInput,
  CreatedApiTokenResponse,
  EvidenceResponse,
  IssueIntake,
  LoginLocalInput,
  OrgSettingsDocument,
  OverlapPreview,
  OrgMemberEntry,
  OrgMembership,
  Project,
  ProjectConnectionTestResult,
  ProjectRefsSnapshot,
  RequestChangesInput,
  ReviewComment,
  ReviewCommentInput,
  ReviseSpecInput,
  RuntimeCapabilities,
  RunSummary,
  SetupLocalAdminInput,
  SpecRevision,
  SpecFilesResponse,
  TrackerConnection,
  TrackerConnectionTestResult,
  UpdateCapacityPolicyInput,
  UpdateProjectInput,
  UpdateTrackerConnectionInput,
  WorkflowTemplate,
} from './types';

export class ApiError extends Error {
  status: number;
  code?: string;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export type HeaderFactory = (extra?: Record<string, string>) => Record<string, string>;

export interface IssueActionOptions {
  enqueueSpecAuthoring?: boolean;
  title?: string;
}

export interface IssueDecompositionChildInput {
  title: string;
  slug?: string;
}

export interface IssueDecompositionResult {
  intake: IssueIntake;
  plan: {
    issueNumber: string;
    title: string;
    children: Array<{
      title: string;
      reservedChangeKey: string;
    }>;
  };
  linkedSpecs: SpecRevision[];
}

export interface LeaseReapResult {
  reapedTaskIds: string[];
  pgReaped: number;
}

export interface TemplateValidationResult {
  valid: true;
  slug: string;
  version: number;
  definitionSha: string;
  entryNodeKeys: string[];
  topologicalOrder: string[];
}

export interface ResourceLockReleaseResult {
  released: boolean;
  lockKey: string;
}

async function requestJson<T>(
  url: string,
  getHeaders: HeaderFactory,
  init: RequestInit = {},
  onUnauthorized?: () => void,
): Promise<T> {
  const extraHeaders: Record<string, string> = {};
  if (init.body && typeof init.body === 'string') {
    extraHeaders['content-type'] = 'application/json';
  }
  const res = await fetch(url, {
    ...init,
    credentials: 'same-origin',
    headers: getHeaders({ ...extraHeaders, ...(init.headers as Record<string, string> | undefined) }),
  });

  if (res.status === 401) {
    onUnauthorized?.();
    throw new ApiError(401, 'Authentication required', 'unauthorized');
  }

  const text = await res.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { message: text };
    }
  }

  if (!res.ok) {
    const record = (parsed ?? {}) as Record<string, unknown>;
    const msg =
      typeof record.message === 'string'
        ? record.message
        : typeof record.error === 'string'
          ? record.error
          : `Request failed (${res.status})`;
    const code = typeof record.error === 'string' ? record.error : undefined;
    throw new ApiError(res.status, msg, code);
  }

  return parsed as T;
}

export function createApiClient(getHeaders: HeaderFactory, onUnauthorized?: () => void) {
  return {
    getAuthStatus: async (): Promise<AuthStatusInfo> => {
      return requestJson<AuthStatusInfo>(
        '/api/v1/auth/status',
        getHeaders,
        { method: 'GET' },
        onUnauthorized,
      );
    },
    getAuthMe: async (): Promise<AuthMeResponse> => {
      return requestJson<AuthMeResponse>(
        '/api/v1/auth/me',
        getHeaders,
        { method: 'GET' },
        onUnauthorized,
      );
    },
    setupLocalAdmin: async (input: SetupLocalAdminInput): Promise<AuthSessionResponse> => {
      return requestJson<AuthSessionResponse>(
        '/api/v1/auth/setup',
        getHeaders,
        { method: 'POST', body: JSON.stringify(input) },
        onUnauthorized,
      );
    },
    loginLocal: async (input: LoginLocalInput): Promise<AuthSessionResponse> => {
      return requestJson<AuthSessionResponse>(
        '/api/v1/auth/login',
        getHeaders,
        { method: 'POST', body: JSON.stringify(input) },
        onUnauthorized,
      );
    },
    logoutSession: async (): Promise<{ ok: boolean }> => {
      return requestJson<{ ok: boolean }>(
        '/api/v1/auth/logout',
        getHeaders,
        { method: 'POST', body: JSON.stringify({}) },
        onUnauthorized,
      );
    },
    switchOrg: async (
      orgId: string,
    ): Promise<{ identity: AuthMeResponse['identity']; membership: OrgMembership }> => {
      return requestJson(
        '/api/v1/auth/switch-org',
        getHeaders,
        { method: 'POST', body: JSON.stringify({ orgId }) },
        onUnauthorized,
      );
    },
    listApiTokens: async (): Promise<ApiTokenSummary[]> => {
      const data = await requestJson<{ tokens?: ApiTokenSummary[] }>(
        '/api/v1/auth/tokens',
        getHeaders,
        { method: 'GET' },
        onUnauthorized,
      );
      return data.tokens ?? [];
    },
    createApiToken: async (input: CreateApiTokenInput): Promise<CreatedApiTokenResponse> => {
      return requestJson<CreatedApiTokenResponse>(
        '/api/v1/auth/tokens',
        getHeaders,
        { method: 'POST', body: JSON.stringify(input) },
        onUnauthorized,
      );
    },
    revokeApiToken: async (id: string): Promise<{ revoked: boolean }> => {
      return requestJson<{ revoked: boolean }>(
        `/api/v1/auth/tokens/${encodeURIComponent(id)}`,
        getHeaders,
        { method: 'DELETE' },
        onUnauthorized,
      );
    },
    listOrgMembers: async (): Promise<OrgMemberEntry[]> => {
      const data = await requestJson<{ members?: OrgMemberEntry[] }>(
        '/api/v1/org/members',
        getHeaders,
        { method: 'GET' },
        onUnauthorized,
      );
      return data.members ?? [];
    },
    addOrgMember: async (
      input: AddOrgMemberInput,
    ): Promise<{ user: OrgMemberEntry['user']; membership: OrgMembership }> => {
      return requestJson(
        '/api/v1/org/members',
        getHeaders,
        { method: 'POST', body: JSON.stringify(input) },
        onUnauthorized,
      );
    },
    updateOrgMemberRole: async (userId: string, role: OrgMemberEntry['role']): Promise<OrgMembership> => {
      const data = await requestJson<{ membership: OrgMembership }>(
        `/api/v1/org/members/${encodeURIComponent(userId)}`,
        getHeaders,
        { method: 'PATCH', body: JSON.stringify({ role }) },
        onUnauthorized,
      );
      return data.membership;
    },
    removeOrgMember: async (userId: string): Promise<void> => {
      await requestJson<null>(
        `/api/v1/org/members/${encodeURIComponent(userId)}`,
        getHeaders,
        { method: 'DELETE' },
        onUnauthorized,
      );
    },
    listProjects: async (): Promise<Project[]> => {
      const data = await requestJson<{ projects?: Project[] }>('/api/v1/projects', getHeaders, {}, onUnauthorized);
      return data.projects ?? [];
    },
    registerProject: async (payload: {
      forgeKind: Project['forgeKind'];
      forgeInstance: string;
      forgeRepoId: string;
      defaultBranch: string;
      forgeSecretRef?: string;
      localRepoPath?: string;
    }): Promise<Project> => {
      return requestJson<Project>(
        '/api/v1/projects',
        getHeaders,
        { method: 'POST', body: JSON.stringify(payload) },
        onUnauthorized,
      );
    },
    getOrgSettings: async (): Promise<OrgSettingsDocument> => {
      const data = await requestJson<OrgSettingsDocument | { settings: OrgSettingsDocument }>(
        '/api/v1/settings',
        getHeaders,
        { method: 'GET' },
        onUnauthorized,
      );
      return 'settings' in data ? data.settings : data;
    },
    updateOrgSettings: async (input: OrgSettingsDocument): Promise<OrgSettingsDocument> => {
      const data = await requestJson<OrgSettingsDocument | { settings: OrgSettingsDocument }>(
        '/api/v1/settings',
        getHeaders,
        { method: 'PUT', body: JSON.stringify(input) },
        onUnauthorized,
      );
      return 'settings' in data ? data.settings : data;
    },
    getRuntimeCapabilities: async (): Promise<RuntimeCapabilities> => {
      const data = await requestJson<{ capabilities: RuntimeCapabilities }>(
        '/api/v1/settings/runtime-capabilities',
        getHeaders,
        { method: 'GET' },
        onUnauthorized,
      );
      return data.capabilities;
    },
    updateProject: async (projectId: string, input: UpdateProjectInput): Promise<Project> => {
      return requestJson<Project>(
        `/api/v1/projects/${encodeURIComponent(projectId)}`,
        getHeaders,
        { method: 'PATCH', body: JSON.stringify(input) },
        onUnauthorized,
      );
    },
    deleteProject: async (projectId: string): Promise<void> => {
      await requestJson<null>(
        `/api/v1/projects/${encodeURIComponent(projectId)}`,
        getHeaders,
        { method: 'DELETE' },
        onUnauthorized,
      );
    },
    testProjectConnection: async (projectId: string): Promise<ProjectConnectionTestResult> => {
      return requestJson<ProjectConnectionTestResult>(
        `/api/v1/projects/${encodeURIComponent(projectId)}/test-connection`,
        getHeaders,
        { method: 'POST', body: JSON.stringify({}) },
        onUnauthorized,
      );
    },
    getProjectRefs: async (projectId: string): Promise<ProjectRefsSnapshot> => {
      return requestJson<ProjectRefsSnapshot>(
        `/api/v1/projects/${encodeURIComponent(projectId)}/refs`,
        getHeaders,
        { method: 'GET' },
        onUnauthorized,
      );
    },
    listTrackers: async (): Promise<TrackerConnection[]> => {
      const data = await requestJson<
        TrackerConnection[] | { trackers?: TrackerConnection[] }
      >('/api/v1/settings/trackers', getHeaders, { method: 'GET' }, onUnauthorized);
      return Array.isArray(data) ? data : data.trackers ?? [];
    },
    createTracker: async (input: CreateTrackerConnectionInput): Promise<TrackerConnection> => {
      return requestJson<TrackerConnection>(
        '/api/v1/settings/trackers',
        getHeaders,
        { method: 'POST', body: JSON.stringify(input) },
        onUnauthorized,
      );
    },
    updateTracker: async (
      trackerId: string,
      input: UpdateTrackerConnectionInput,
    ): Promise<TrackerConnection> => {
      return requestJson<TrackerConnection>(
        `/api/v1/settings/trackers/${encodeURIComponent(trackerId)}`,
        getHeaders,
        { method: 'PATCH', body: JSON.stringify(input) },
        onUnauthorized,
      );
    },
    deleteTracker: async (trackerId: string): Promise<void> => {
      await requestJson<null>(
        `/api/v1/settings/trackers/${encodeURIComponent(trackerId)}`,
        getHeaders,
        { method: 'DELETE' },
        onUnauthorized,
      );
    },
    testTracker: async (trackerId: string): Promise<TrackerConnectionTestResult> => {
      return requestJson<TrackerConnectionTestResult>(
        `/api/v1/settings/trackers/${encodeURIComponent(trackerId)}/test`,
        getHeaders,
        { method: 'POST', body: JSON.stringify({}) },
        onUnauthorized,
      );
    },
    listSpecs: async (projectId: string): Promise<SpecRevision[]> => {
      const data = await requestJson<{ specs?: SpecRevision[] }>(
        `/api/v1/projects/${projectId}/specs`,
        getHeaders,
        {},
        onUnauthorized,
      );
      return data.specs ?? [];
    },
    syncSpecs: async (projectId: string): Promise<{
      created?: SpecRevision[];
      unchanged?: SpecRevision[];
      rejected?: unknown[];
      archived?: unknown[];
      sourceSha?: string;
    }> => {
      return requestJson(
        `/api/v1/projects/${projectId}/sync-specs`,
        getHeaders,
        { method: 'POST', body: JSON.stringify({}) },
        onUnauthorized,
      );
    },
    listIssueIntakes: async (projectId: string): Promise<IssueIntake[]> => {
      const data = await requestJson<
        Partial<{ issueIntakes: IssueIntake[]; intakes: IssueIntake[] }> | IssueIntake[]
      >(`/api/v1/projects/${projectId}/issue-intakes`, getHeaders, {}, onUnauthorized);
      if (Array.isArray(data)) return data;
      return data.issueIntakes ?? data.intakes ?? [];
    },
    createTopicIntake: async (
      projectId: string,
      input: CreateTopicIntakeInput,
    ): Promise<IssueIntake> => {
      const data = await requestJson<IssueIntake | { intake: IssueIntake }>(
        `/api/v1/projects/${encodeURIComponent(projectId)}/issue-intakes`,
        getHeaders,
        { method: 'POST', body: JSON.stringify(input) },
        onUnauthorized,
      );
      return 'intake' in data ? data.intake : data;
    },
    clarifyIssueIntake: async (
      projectId: string,
      intakeId: string,
      input: ClarifyIntakeInput,
    ): Promise<IssueIntake> => {
      const data = await requestJson<IssueIntake | { intake: IssueIntake }>(
        `/api/v1/projects/${encodeURIComponent(projectId)}/issue-intakes/${encodeURIComponent(intakeId)}/clarify`,
        getHeaders,
        { method: 'POST', body: JSON.stringify(input) },
        onUnauthorized,
      );
      return 'intake' in data ? data.intake : data;
    },
    reviseSpecIntake: async (
      projectId: string,
      intakeId: string,
      input: ReviseSpecInput,
    ): Promise<IssueIntake> => {
      const data = await requestJson<IssueIntake | { intake: IssueIntake }>(
        `/api/v1/projects/${encodeURIComponent(projectId)}/issue-intakes/${encodeURIComponent(intakeId)}/revise-spec`,
        getHeaders,
        { method: 'POST', body: JSON.stringify(input) },
        onUnauthorized,
      );
      return 'intake' in data ? data.intake : data;
    },
    getSpecFiles: async (
      projectId: string,
      specId: string,
    ): Promise<SpecFilesResponse> => {
      return requestJson<SpecFilesResponse>(
        `/api/v1/projects/${encodeURIComponent(projectId)}/specs/${encodeURIComponent(specId)}/files`,
        getHeaders,
        { method: 'GET' },
        onUnauthorized,
      );
    },
    triggerIssueAction: async (
      projectId: string,
      issueNumber: string,
      action: 'triage' | 'author-spec',
      options?: IssueActionOptions,
    ): Promise<unknown> => {
      return requestJson(
        `/api/v1/projects/${projectId}/issue-intakes/${encodeURIComponent(issueNumber)}/${action}`,
        getHeaders,
        {
          method: 'POST',
          body: JSON.stringify({
            enqueueSpecAuthoring: options?.enqueueSpecAuthoring ?? true,
            ...(options?.title ? { title: options.title } : {}),
          }),
        },
        onUnauthorized,
      );
    },
    decomposeIssueIntake: async (
      projectId: string,
      issueNumber: string,
      children: IssueDecompositionChildInput[],
    ): Promise<IssueDecompositionResult> => {
      return requestJson<IssueDecompositionResult>(
        `/api/v1/projects/${projectId}/issue-intakes/${encodeURIComponent(issueNumber)}/decompose`,
        getHeaders,
        { method: 'POST', body: JSON.stringify({ children }) },
        onUnauthorized,
      );
    },
    compileIssueDraft: async (payload: {
      issueNumber: string;
      title: string;
      body: string;
      targetPaths: string[];
      verificationCommands: string[];
    }): Promise<CompiledIssueDraft> => {
      return requestJson<CompiledIssueDraft>(
        '/api/v1/specs/compile-issue',
        getHeaders,
        { method: 'POST', body: JSON.stringify(payload) },
        onUnauthorized,
      );
    },
    listTemplates: async (): Promise<WorkflowTemplate[]> => {
      const data = await requestJson<{ templates?: WorkflowTemplate[] }>(
        '/api/v1/templates',
        getHeaders,
        {},
        onUnauthorized,
      );
      return data.templates ?? [];
    },
    createTemplate: async (definition: Record<string, unknown>): Promise<WorkflowTemplate> => {
      return requestJson<WorkflowTemplate>(
        '/api/v1/templates',
        getHeaders,
        { method: 'POST', body: JSON.stringify(definition) },
        onUnauthorized,
      );
    },
    toggleTemplateEnabled: async (
      templateId: string,
      enabled: boolean,
    ): Promise<WorkflowTemplate> => {
      return requestJson<WorkflowTemplate>(
        `/api/v1/templates/${encodeURIComponent(templateId)}`,
        getHeaders,
        { method: 'PATCH', body: JSON.stringify({ enabled }) },
        onUnauthorized,
      );
    },
    validateTemplate: async (definition: Record<string, unknown>): Promise<TemplateValidationResult> => {
      return requestJson<TemplateValidationResult>(
        '/api/v1/templates/validate',
        getHeaders,
        { method: 'POST', body: JSON.stringify(definition) },
        onUnauthorized,
      );
    },
    checkBatchOverlap: async (specs: Array<{ changeKey: string; targetPaths: string[] }>): Promise<OverlapPreview> => {
      return requestJson<OverlapPreview>(
        '/api/v1/batches/overlap-check',
        getHeaders,
        { method: 'POST', body: JSON.stringify({ specs }) },
        onUnauthorized,
      );
    },
    dispatchBatch: async (payload: {
      projectId: string;
      specIds: string[];
      templateSlug: string;
      backendOverride?: string;
      modelOverride?: string;
      reviewerModel?: string;
    }): Promise<{ runs?: RunSummary[]; waves?: unknown[] }> => {
      return requestJson(
        '/api/v1/batches',
        getHeaders,
        {
          method: 'POST',
          body: JSON.stringify({
            projectId: payload.projectId,
            specIds: payload.specIds,
            templateSlug: payload.templateSlug,
            agentBackend: payload.backendOverride,
            agentModel: payload.modelOverride,
            reviewerModel: payload.reviewerModel,
          }),
        },
        onUnauthorized,
      );
    },
    listRuns: async (): Promise<RunSummary[]> => {
      const data = await requestJson<{ runs?: RunSummary[] }>('/api/v1/runs', getHeaders, {}, onUnauthorized);
      return data.runs ?? [];
    },
    getRunLogs: async (
      runId: string,
    ): Promise<Array<{ timestamp: string; stage: string; chunk: string }>> => {
      const data = await requestJson<{
        entries?: Array<{ timestamp: string; stage: string; chunk: string }>;
      }>(`/api/v1/runs/${runId}/logs`, getHeaders, {}, onUnauthorized);
      return data.entries ?? [];
    },
    getRunEvidence: async (runId: string, generation?: number): Promise<EvidenceResponse> => {
      const qs = generation ? `?generation=${generation}` : '';
      return requestJson<EvidenceResponse>(
        `/api/v1/runs/${runId}/evidence${qs}`,
        getHeaders,
        {},
        onUnauthorized,
      );
    },
    listRunComments: async (
      runId: string,
      generation?: number,
    ): Promise<ReviewComment[]> => {
      const query = generation === undefined ? '' : `?generation=${generation}`;
      const data = await requestJson<
        ReviewComment[] | { comments?: ReviewComment[] }
      >(`/api/v1/runs/${encodeURIComponent(runId)}/comments${query}`, getHeaders, {}, onUnauthorized);
      return Array.isArray(data) ? data : data.comments ?? [];
    },
    addRunComment: async (
      runId: string,
      input: ReviewCommentInput,
    ): Promise<ReviewComment> => {
      const data = await requestJson<ReviewComment | { comment: ReviewComment }>(
        `/api/v1/runs/${encodeURIComponent(runId)}/comments`,
        getHeaders,
        { method: 'POST', body: JSON.stringify(input) },
        onUnauthorized,
      );
      return 'comment' in data ? data.comment : data;
    },
    requestRunChanges: async (
      runId: string,
      input: RequestChangesInput,
    ): Promise<{ ok: true; run?: RunSummary; commentsAdded?: number }> => {
      return requestJson(
        `/api/v1/runs/${encodeURIComponent(runId)}/request-changes`,
        getHeaders,
        { method: 'POST', body: JSON.stringify(input) },
        onUnauthorized,
      );
    },
    controlRun: async (runId: string, action: 'retry' | 'cancel' | 'reconcile-publish'): Promise<unknown> => {
      return requestJson(
        `/api/v1/runs/${runId}/${action}`,
        getHeaders,
        { method: 'POST', body: JSON.stringify({}) },
        onUnauthorized,
      );
    },
    rebaseRun: async (runId: string, newBaseSha: string): Promise<unknown> => {
      return requestJson(
        `/api/v1/runs/${runId}/rebase`,
        getHeaders,
        { method: 'POST', body: JSON.stringify({ newBaseSha }) },
        onUnauthorized,
      );
    },
    decideRun: async (
      runId: string,
      approve: boolean,
      binding: {
        expectedGeneration: number;
        expectedHeadSha: string;
        expectedDiffSha: string;
        comment?: string;
        publishNow?: boolean;
      },
      publishNow?: boolean,
    ): Promise<unknown> => {
      const endpoint = approve ? 'approve' : 'reject';
      const { publishNow: bindingPublishNow, ...decisionBinding } = binding;
      return requestJson(
        `/api/v1/runs/${runId}/${endpoint}`,
        getHeaders,
        {
          method: 'POST',
          body: JSON.stringify({
            ...decisionBinding,
            ...(approve ? { publishNow: publishNow ?? bindingPublishNow ?? true } : {}),
          }),
        },
        onUnauthorized,
      );
    },
    getCapacity: async (): Promise<CapacitySnapshot | null> => {
      try {
        return await requestJson<CapacitySnapshot>('/api/v1/capacity', getHeaders, {}, onUnauthorized);
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) return null;
        throw err;
      }
    },
    updateCapacityPolicy: async (input: UpdateCapacityPolicyInput): Promise<CapacityPolicy> => {
      const data = await requestJson<CapacityPolicy | { policy: CapacityPolicy }>(
        '/api/v1/capacity/policy',
        getHeaders,
        { method: 'PUT', body: JSON.stringify(input) },
        onUnauthorized,
      );
      return 'policy' in data ? data.policy : data;
    },
    releaseResourceLock: async (lockKey: string): Promise<ResourceLockReleaseResult> => {
      return requestJson<ResourceLockReleaseResult>(
        `/api/v1/capacity/locks/${encodeURIComponent(lockKey)}`,
        getHeaders,
        { method: 'DELETE' },
        onUnauthorized,
      );
    },
    reapExpiredLeases: async (): Promise<LeaseReapResult> => {
      return requestJson<LeaseReapResult>(
        '/api/v1/admin/reap-leases',
        getHeaders,
        { method: 'POST', body: JSON.stringify({}) },
        onUnauthorized,
      );
    },
  };
}

/**
 * Fetch-based SSE Stream Client:
 * Supports Authorization: Bearer headers (so OIDC production mode gets real-time SSE too!)
 * with exponential backoff reconnect.
 */
export function connectSseStream(
  url: string,
  getHeaders: HeaderFactory,
  handlers: {
    onOpen?: () => void;
    onEvent: (eventName: string, data: unknown, raw: string) => void;
    onError?: (err: unknown) => void;
    onUnauthorized?: () => void;
  },
): () => void {
  let closed = false;
  let controller: AbortController | null = null;
  let retryDelayMs = 1000;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const start = async () => {
    if (closed) return;
    controller = new AbortController();
    try {
      const res = await fetch(url, {
        credentials: 'same-origin',
        headers: getHeaders({ accept: 'text/event-stream' }),
        signal: controller.signal,
      });

      if (res.status === 401) {
        handlers.onUnauthorized?.();
        return;
      }
      if (!res.ok || !res.body) {
        throw new Error(`SSE HTTP ${res.status}`);
      }

      retryDelayMs = 1000;
      handlers.onOpen?.();

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (!closed) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const frames = buffer.split('\n\n');
        buffer = frames.pop() ?? '';

        for (const frame of frames) {
          let eventName = 'message';
          const dataLines: string[] = [];
          for (const line of frame.split('\n')) {
            if (line.startsWith('event:')) eventName = line.slice(6).trim();
            else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
          }
          if (dataLines.length > 0) {
            const raw = dataLines.join('\n');
            let parsed: unknown = raw;
            try {
              parsed = JSON.parse(raw);
            } catch {
              parsed = raw;
            }
            handlers.onEvent(eventName, parsed, raw);
          }
        }
      }
    } catch (err) {
      if (!closed) {
        handlers.onError?.(err);
      }
    }

    if (!closed) {
      timer = setTimeout(() => {
        retryDelayMs = Math.min(retryDelayMs * 2, 15_000);
        void start();
      }, retryDelayMs);
    }
  };

  void start();

  return () => {
    closed = true;
    if (timer) clearTimeout(timer);
    controller?.abort();
  };
}
