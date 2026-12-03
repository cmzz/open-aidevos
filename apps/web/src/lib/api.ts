import type {
  CapacitySnapshot,
  CompiledIssueDraft,
  EvidenceResponse,
  IssueIntake,
  OverlapPreview,
  Project,
  RunSummary,
  SpecRevision,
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
    listProjects: async (): Promise<Project[]> => {
      const data = await requestJson<{ projects?: Project[] }>('/api/v1/projects', getHeaders, {}, onUnauthorized);
      return data.projects ?? [];
    },
    registerProject: async (payload: {
      forgeKind: Project['forgeKind'];
      forgeInstance: string;
      forgeRepoId: string;
      defaultBranch: string;
      localRepoPath?: string;
    }): Promise<Project> => {
      return requestJson<Project>(
        '/api/v1/projects',
        getHeaders,
        { method: 'POST', body: JSON.stringify(payload) },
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
