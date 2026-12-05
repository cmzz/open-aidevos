import crypto from 'node:crypto';
import type {
  CredentialHandle,
  ExactShaCheck,
  ForgeCapabilities,
  ForgeEvent,
  ForgeActor,
  ForgeActorAccess,
  ForgeActorPermission,
  ForgeActorType,
  ForgeIssue,
  ForgeIssueComment,
  ForgeKind,
  ForgeReviewDetail,
  ForgeReviewReference,
  ForgeReviewThread,
  GitForgeAdapter,
  MergeIntent,
  RawWebhook,
  RepoRef,
  ReviewIntent,
  ReviewResult,
  SetIssueLabelsInput,
  UpsertIssueCommentInput,
} from '@aidevos-open/contracts';
import {
  pushCandidateBundleFromStoreExact,
  type CandidateBundleResolver,
} from './git-push.js';

export interface ForgeHttpRequest {
  url: string;
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  headers: Record<string, string>;
  body?: string;
}

export interface ForgeHttpResponse {
  status: number;
  json: unknown;
  headers?: Headers | Record<string, string | undefined>;
}

export interface ForgeHttpClient {
  request(input: ForgeHttpRequest): Promise<ForgeHttpResponse>;
}

export interface TransientRetryOptions {
  maxAttempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  sleep?: (delayMs: number) => Promise<void>;
}

const transientStatuses = new Set([429, 502, 503, 504]);
const idempotentMethods = new Set<ForgeHttpRequest['method']>(['GET', 'PUT', 'DELETE']);
const maximumRetryAttempts = 3;
const maximumRetryDelayMs = 5_000;

function sleep(delayMs: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, delayMs));
}

function readResponseHeader(
  headers: ForgeHttpResponse['headers'],
  name: string,
): string | undefined {
  if (!headers) return undefined;
  if (typeof (headers as Headers).get === 'function') {
    return (headers as Headers).get(name) ?? undefined;
  }
  const entries = Object.entries(headers as Record<string, string | undefined>);
  const match = entries.find(([key]) => key.toLowerCase() === name.toLowerCase());
  return match?.[1];
}

function retryDelayMs(
  response: ForgeHttpResponse,
  retryNumber: number,
  options: Required<Pick<TransientRetryOptions, 'baseDelayMs' | 'maxDelayMs'>>,
): number {
  const retryAfter = readResponseHeader(response.headers, 'retry-after')?.trim();
  if (retryAfter) {
    const seconds = Number(retryAfter);
    const delayFromSeconds = Number.isFinite(seconds)
      ? Math.max(0, seconds * 1_000)
      : Date.parse(retryAfter) - Date.now();
    if (Number.isFinite(delayFromSeconds)) {
      return Math.min(Math.max(0, delayFromSeconds), options.maxDelayMs);
    }
  }
  const exponentialDelay = options.baseDelayMs * 2 ** (retryNumber - 1);
  return Math.min(exponentialDelay, options.maxDelayMs);
}

export async function withTransientRetry(
  method: ForgeHttpRequest['method'],
  request: () => Promise<ForgeHttpResponse>,
  options: TransientRetryOptions = {},
): Promise<ForgeHttpResponse> {
  const configuredAttempts = Math.floor(options.maxAttempts ?? maximumRetryAttempts);
  const maxAttempts = Math.max(1, Math.min(maximumRetryAttempts, configuredAttempts));
  const baseDelayMs = Math.max(0, options.baseDelayMs ?? 100);
  const maxDelayMs = Math.min(maximumRetryDelayMs, Math.max(0, options.maxDelayMs ?? maximumRetryDelayMs));
  const wait = options.sleep ?? sleep;

  for (let attempt = 1; ; attempt += 1) {
    const response = await request();
    const canRetry =
      attempt < maxAttempts &&
      idempotentMethods.has(method) &&
      transientStatuses.has(response.status);
    if (!canRetry) return response;
    await wait(
      retryDelayMs(response, attempt, {
        baseDelayMs,
        maxDelayMs,
      }),
    );
  }
}

export function createRetryingFetchClient(
  fetchClient: ForgeHttpClient,
  options: TransientRetryOptions = {},
): ForgeHttpClient {
  return {
    async request(input) {
      return withTransientRetry(
        input.method,
        () => fetchClient.request(input),
        options,
      );
    },
  };
}

const rawFetchClient: ForgeHttpClient = {
  async request(input) {
    const res = await fetch(input.url, {
      method: input.method,
      headers: input.headers,
      body: input.body,
    });
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = { raw: text };
    }
    return { status: res.status, json, headers: res.headers };
  },
};

const defaultFetchClient = createRetryingFetchClient(rawFetchClient);

export function resolveGitHubApiBase(repo: RepoRef): string {
  const instance = repo.instance.replace(/\/+$/, '');
  if (repo.forgeKind === 'github' && (instance === 'github.com' || instance === 'https://github.com')) {
    return 'https://api.github.com';
  }
  const withProto = /^https?:\/\//.test(instance) ? instance : `https://${instance}`;
  return `${withProto}/api/v3`;
}

export function resolveGitLabApiBase(repo: RepoRef): string {
  const instance = repo.instance.replace(/\/+$/, '');
  const withProto = /^https?:\/\//.test(instance) ? instance : `https://${instance}`;
  return `${withProto}/api/v4`;
}

export function resolveGiteaApiBase(repo: RepoRef): string {
  const instance = repo.instance.replace(/\/+$/, '');
  const withProto = /^https?:\/\//.test(instance) ? instance : `http://${instance}`;
  return `${withProto}/api/v1`;
}

function timingSafeHexEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function deterministicWebhookDeliveryId(
  forgeKind: ForgeKind,
  repoId: string,
  eventHeader: string,
  rawBody: string,
): string {
  return crypto
    .createHash('sha256')
    .update(`${forgeKind}:${repoId}:${eventHeader}:${rawBody}`)
    .digest('hex');
}

function prefixDraftTitle(title: string, draft: boolean | undefined): string {
  return draft === true && !title.startsWith('Draft: ') ? `Draft: ${title}` : title;
}

interface WebhookUser {
  login?: string;
  id?: number | string;
  type?: string;
}

interface WebhookActorPayload {
  action?: string;
  ref?: string;
  after?: string;
  commits?: Array<{ added?: string[]; modified?: string[]; removed?: string[] }>;
  repository?: { full_name?: string; html_url?: string };
  sender?: WebhookUser;
  issue?: {
    number?: number | string;
    pull_request?: unknown;
    user?: WebhookUser;
  };
  pull_request?: {
    number?: number | string;
    merged?: boolean;
    draft?: boolean;
    head?: { sha?: string; ref?: string };
    base?: { ref?: string };
    user?: WebhookUser;
    html_url?: string;
  };
  comment?: {
    id?: number | string;
    body?: string;
    user?: WebhookUser;
  };
  review?: {
    state?: string;
    user?: WebhookUser;
    commit_id?: string;
    body?: string;
  };
  label?: { name?: string };
}

interface RestUser {
  login?: string;
  id?: number | string;
  type?: string;
}

interface RestIssue {
  id?: number | string;
  number?: number | string;
  title?: string;
  body?: string | null;
  state?: string;
  user?: RestUser;
  labels?: Array<{ name?: string } | string>;
  html_url?: string;
  created_at?: string;
  updated_at?: string;
  closed_at?: string | null;
  author_association?: string;
  pull_request?: unknown;
}

interface RestIssueComment {
  id?: number | string;
  body?: string | null;
  user?: RestUser;
  html_url?: string;
  created_at?: string;
  updated_at?: string;
  author_association?: string;
}

interface RestReview {
  id?: number | string;
  number?: number | string;
  title?: string;
  body?: string | null;
  state?: string;
  merged?: boolean;
  draft?: boolean;
  user?: RestUser;
  head?: { sha?: string; ref?: string };
  base?: { ref?: string };
  html_url?: string;
  created_at?: string;
  updated_at?: string;
}

interface RestReviewThread {
  id?: number | string;
  body?: string | null;
  user?: RestUser;
  path?: string;
  line?: number | null;
  original_line?: number | null;
  side?: string;
  html_url?: string;
  created_at?: string;
  updated_at?: string;
}

interface GitLabUser {
  username?: string;
  name?: string;
  id?: number | string;
  type?: string;
  bot?: boolean;
}

interface GitLabIssue {
  id?: number | string;
  iid?: number | string;
  title?: string;
  description?: string | null;
  state?: string;
  author?: GitLabUser;
  labels?: Array<{ title?: string; name?: string } | string>;
  web_url?: string;
  created_at?: string;
  updated_at?: string;
  closed_at?: string | null;
}

interface GitLabNote {
  id?: number | string;
  body?: string | null;
  note?: string | null;
  author?: GitLabUser;
  user?: GitLabUser;
  web_url?: string;
  created_at?: string;
  updated_at?: string;
  system?: boolean;
  position?: {
    new_path?: string;
    new_line?: number | null;
    old_path?: string;
    old_line?: number | null;
  };
  resolved?: boolean;
}

interface GitLabReview {
  id?: number | string;
  iid?: number | string;
  title?: string;
  description?: string | null;
  state?: string;
  draft?: boolean;
  work_in_progress?: boolean;
  author?: GitLabUser;
  user?: GitLabUser;
  sha?: string;
  source_branch?: string;
  target_branch?: string;
  web_url?: string;
  created_at?: string;
  updated_at?: string;
}

interface GitLabDiscussion {
  id?: number | string;
  individual_note?: boolean;
  notes?: GitLabNote[];
  note?: GitLabNote;
  resolved?: boolean;
}

interface GitLabWebhookPayload {
  object_kind?: string;
  user?: GitLabUser;
  user_username?: string;
  user_name?: string;
  user_id?: number | string;
  ref?: string;
  after?: string;
  commits?: Array<{ added?: string[]; modified?: string[]; removed?: string[] }>;
  project?: { path_with_namespace?: string; web_url?: string };
  object_attributes?: {
    id?: number | string;
    iid?: number | string;
    action?: string;
    state?: string;
    title?: string;
    description?: string | null;
    note?: string | null;
    noteable_type?: string;
    noteable_id?: number | string;
    target_branch?: string;
    source_branch?: string;
    last_commit?: { id?: string };
    sha?: string;
    labels?: Array<{ title?: string; name?: string } | string>;
  };
  issue?: { iid?: number | string; number?: number | string };
  merge_request?: {
    iid?: number | string;
    last_commit?: { id?: string };
    target_branch?: string;
    source_branch?: string;
  };
  changes?: {
    labels?: Array<{ title?: string; name?: string } | string> | {
      previous?: Array<{ title?: string; name?: string } | string>;
      current?: Array<{ title?: string; name?: string } | string>;
    };
  };
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function normalizeActorType(user: WebhookUser | RestUser | undefined): ForgeActorType {
  const login = user?.login ?? '';
  const type = user?.type?.toLowerCase();
  if (type === 'bot' || login.endsWith('[bot]')) return 'bot';
  if (type === 'app') return 'app';
  if (type === 'user' || type === 'human') return 'human';
  return 'unknown';
}

function normalizeActor(user: WebhookUser | RestUser | undefined): ForgeActor | undefined {
  if (!user?.login) return undefined;
  return {
    login: user.login,
    id: user.id,
    actorType: normalizeActorType(user),
  };
}

function requiredActor(user: WebhookUser | RestUser | undefined): ForgeActor {
  const actor = normalizeActor(user);
  if (!actor) {
    throw new Error('Forge response missing actor login (fail-closed)');
  }
  return actor;
}

function normalizeActorFromWebhook(payload: WebhookActorPayload): ForgeActor | undefined {
  return normalizeActor(
    payload.sender ??
      payload.comment?.user ??
      payload.review?.user ??
      payload.issue?.user ??
      payload.pull_request?.user,
  );
}

function normalizePermission(value: unknown): ForgeActorPermission {
  switch (String(value ?? '').toLowerCase()) {
    case 'admin':
      return 'admin';
    case 'maintain':
      return 'maintain';
    case 'write':
      return 'write';
    case 'triage':
      return 'triage';
    case 'read':
      return 'read';
    case 'none':
      return 'none';
    default:
      return 'unknown';
  }
}

function normalizeLabelNames(labels: RestIssue['labels']): string[] {
  return (labels ?? [])
    .map((label) => (typeof label === 'string' ? label : label.name))
    .filter((label): label is string => Boolean(label))
    .sort();
}

function normalizeIssue(issue: RestIssue, fallbackIssueNumber: string): ForgeIssue {
  const number = issue.number === undefined ? fallbackIssueNumber : String(issue.number);
  if (!number) {
    throw new Error('Forge issue response missing issue number (fail-closed)');
  }
  return {
    id: issue.id === undefined ? undefined : String(issue.id),
    number,
    title: issue.title ?? '',
    body: issue.body ?? '',
    state: issue.state === 'closed' ? 'closed' : 'open',
    author: requiredActor(issue.user),
    labels: normalizeLabelNames(issue.labels),
    url: issue.html_url ?? '',
    createdAt: issue.created_at ?? '',
    updatedAt: issue.updated_at ?? '',
    closedAt: issue.closed_at ?? undefined,
    authorAssociation: issue.author_association,
  };
}

function normalizeIssueComment(comment: RestIssueComment): ForgeIssueComment {
  if (comment.id === undefined) {
    throw new Error('Forge comment response missing id (fail-closed)');
  }
  return {
    id: String(comment.id),
    body: comment.body ?? '',
    author: requiredActor(comment.user),
    url: comment.html_url ?? '',
    createdAt: comment.created_at ?? '',
    updatedAt: comment.updated_at ?? '',
    authorAssociation: comment.author_association,
  };
}

function normalizeReviewDetail(review: RestReview, fallbackReviewId: string): ForgeReviewDetail {
  const id = review.number === undefined ? review.id : review.number;
  const normalizedId = id === undefined ? fallbackReviewId : String(id);
  const headSha = review.head?.sha;
  const sourceBranch = review.head?.ref;
  const targetBranch = review.base?.ref;
  if (!normalizedId || !headSha || !sourceBranch || !targetBranch) {
    throw new Error('Forge review response missing exact head/source/target identity (fail-closed)');
  }
  return {
    id: normalizedId,
    title: review.title ?? '',
    body: review.body ?? '',
    state: review.merged ? 'merged' : review.state === 'closed' ? 'closed' : 'open',
    draft: Boolean(review.draft) || (review.title ?? '').startsWith('Draft: '),
    author: requiredActor(review.user),
    headSha,
    sourceRef: `refs/heads/${sourceBranch}`,
    targetRef: `refs/heads/${targetBranch}`,
    url: review.html_url ?? '',
    createdAt: review.created_at ?? '',
    updatedAt: review.updated_at ?? '',
  };
}

function normalizeReviewThread(thread: RestReviewThread): ForgeReviewThread {
  if (thread.id === undefined) {
    throw new Error('Forge review thread response missing id (fail-closed)');
  }
  const side = thread.side?.toUpperCase();
  return {
    id: String(thread.id),
    body: thread.body ?? '',
    author: requiredActor(thread.user),
    path: thread.path,
    line: thread.line ?? thread.original_line ?? undefined,
    side: side === 'LEFT' || side === 'RIGHT' ? side : undefined,
    url: thread.html_url,
    createdAt: thread.created_at,
    updatedAt: thread.updated_at,
  };
}

function normalizeGitLabActor(user: GitLabUser | undefined): ForgeActor | undefined {
  if (!user?.username) return undefined;
  return normalizeActor({
    login: user.username,
    id: user.id,
    type: user.bot ? 'Bot' : user.type ?? 'User',
  });
}

function requiredGitLabActor(user: GitLabUser | undefined): ForgeActor {
  const actor = normalizeGitLabActor(user);
  if (!actor) {
    throw new Error('GitLab response missing actor username (fail-closed)');
  }
  return actor;
}

function normalizeGitLabLabelNames(
  labels:
    | GitLabIssue['labels']
    | NonNullable<GitLabWebhookPayload['object_attributes']>['labels'],
): string[] {
  return (labels ?? [])
    .map((label) => (typeof label === 'string' ? label : label.title ?? label.name))
    .filter((label): label is string => Boolean(label))
    .sort();
}

function normalizeGitLabIssue(issue: GitLabIssue, fallbackIssueNumber: string): ForgeIssue {
  const number = issue.iid === undefined ? fallbackIssueNumber : String(issue.iid);
  if (!number) {
    throw new Error('GitLab issue response missing issue iid (fail-closed)');
  }
  return {
    id: issue.id === undefined ? undefined : String(issue.id),
    number,
    title: issue.title ?? '',
    body: issue.description ?? '',
    state: issue.state === 'closed' ? 'closed' : 'open',
    author: requiredGitLabActor(issue.author),
    labels: normalizeGitLabLabelNames(issue.labels),
    url: issue.web_url ?? '',
    createdAt: issue.created_at ?? '',
    updatedAt: issue.updated_at ?? '',
    closedAt: issue.closed_at ?? undefined,
    authorAssociation: undefined,
  };
}

function normalizeGitLabIssueComment(note: GitLabNote): ForgeIssueComment {
  if (note.id === undefined) {
    throw new Error('GitLab note response missing id (fail-closed)');
  }
  return {
    id: String(note.id),
    body: note.body ?? note.note ?? '',
    author: requiredGitLabActor(note.author ?? note.user),
    url: note.web_url ?? '',
    createdAt: note.created_at ?? '',
    updatedAt: note.updated_at ?? '',
    authorAssociation: undefined,
  };
}

function normalizeGitLabReview(review: GitLabReview, fallbackReviewId: string): ForgeReviewDetail {
  const id = review.iid === undefined ? review.id : review.iid;
  const normalizedId = id === undefined ? fallbackReviewId : String(id);
  const headSha = review.sha;
  const sourceBranch = review.source_branch;
  const targetBranch = review.target_branch;
  if (!normalizedId || !headSha || !sourceBranch || !targetBranch) {
    throw new Error('GitLab review response missing exact head/source/target identity (fail-closed)');
  }
  const title = review.title ?? '';
  return {
    id: normalizedId,
    title,
    body: review.description ?? '',
    state: review.state === 'merged' ? 'merged' : review.state === 'closed' ? 'closed' : 'open',
    draft:
      review.draft === true ||
      review.work_in_progress === true ||
      /^(?:Draft|WIP): /.test(title),
    author: requiredGitLabActor(review.author ?? review.user),
    headSha,
    sourceRef: `refs/heads/${sourceBranch}`,
    targetRef: `refs/heads/${targetBranch}`,
    url: review.web_url ?? '',
    createdAt: review.created_at ?? '',
    updatedAt: review.updated_at ?? '',
  };
}

function normalizeGitLabReviewThread(
  note: GitLabNote,
  resolved: boolean | undefined,
): ForgeReviewThread {
  if (note.id === undefined) {
    throw new Error('GitLab review note response missing id (fail-closed)');
  }
  const path = note.position?.new_path ?? note.position?.old_path;
  const line = note.position?.new_line ?? note.position?.old_line ?? undefined;
  const side = note.position?.new_line != null ? 'RIGHT' : note.position?.old_line != null ? 'LEFT' : undefined;
  return {
    id: String(note.id),
    body: note.body ?? note.note ?? '',
    author: requiredGitLabActor(note.author ?? note.user),
    path,
    line,
    side,
    resolved: note.resolved ?? resolved,
    url: note.web_url,
    createdAt: note.created_at,
    updatedAt: note.updated_at,
  };
}

function normalizeGitLabPermission(value: unknown, actor: ForgeActor): ForgeActorPermission {
  const accessLevel = Number(value);
  if (!Number.isFinite(accessLevel)) return 'none';
  if (actor.actorType === 'bot') return 'read';
  if (accessLevel >= 50) return 'admin';
  if (accessLevel >= 40) return 'maintain';
  if (accessLevel >= 30) return 'write';
  if (accessLevel >= 20) return 'read';
  return 'none';
}

function gitLabWebhookActor(payload: GitLabWebhookPayload): ForgeActor | undefined {
  const user =
    payload.user ??
    (payload.user_username || payload.user_name
      ? {
          username: payload.user_username ?? payload.user_name,
          id: payload.user_id,
        }
      : undefined);
  return normalizeGitLabActor(user);
}

function normalizeGitLabLabelName(payload: GitLabWebhookPayload): string | undefined {
  const changes = payload.changes?.labels;
  if (Array.isArray(changes)) {
    return normalizeGitLabLabelNames(changes)[0];
  }
  if (changes) {
    const current = normalizeGitLabLabelNames(changes.current);
    const previous = new Set(normalizeGitLabLabelNames(changes.previous));
    return current.find((label) => !previous.has(label)) ?? current[0];
  }
  return normalizeGitLabLabelNames(payload.object_attributes?.labels)[0];
}

function normalizeGitLabWebhookEventFields(
  payload: GitLabWebhookPayload,
): Omit<ForgeEvent, 'deliveryId' | 'forgeKind' | 'instance' | 'repoId' | 'payloadSha'> {
  const attrs = payload.object_attributes;
  const issue = payload.issue;
  const mergeRequest = payload.merge_request;
  const eventKind = payload.object_kind ?? '';
  let type: ForgeEvent['type'] = 'unknown';

  switch (eventKind) {
    case 'issue':
      if (attrs?.action === 'open' || attrs?.action === 'opened') {
        type = 'issue_opened';
      } else if (
        attrs?.action === 'label' ||
        attrs?.action === 'labeled' ||
        (attrs?.action === 'update' && payload.changes?.labels)
      ) {
        type = 'issue_labeled';
      }
      break;
    case 'note':
      if (attrs?.noteable_type === 'MergeRequest' || mergeRequest) {
        type = 'review_comment_created';
      } else if (attrs?.noteable_type === 'Issue' || issue) {
        type = 'issue_comment_created';
      }
      break;
    case 'merge_request':
      if (attrs) {
        if (attrs.action === 'merge' || attrs.state === 'merged') type = 'review_merged';
        else if (attrs.action === 'close' || attrs.state === 'closed') type = 'review_closed';
        else type = 'review_updated';
      }
      break;
    case 'push':
      type = 'push';
      break;
  }

  const issueNumber =
    type === 'issue_opened' || type === 'issue_labeled'
      ? String(attrs?.iid ?? issue?.iid ?? issue?.number ?? '')
      : issue?.iid === undefined && issue?.number === undefined
        ? undefined
        : String(issue?.iid ?? issue?.number);
  const reviewId =
    type === 'review_comment_created'
      ? mergeRequest?.iid === undefined
        ? undefined
        : String(mergeRequest.iid)
      : attrs?.iid === undefined
        ? undefined
        : String(attrs.iid);

  return {
    type,
    reviewId: type === 'issue_opened' || type === 'issue_labeled' ? undefined : reviewId,
    headSha:
      type === 'push'
        ? payload.after
        : attrs?.last_commit?.id ??
          attrs?.sha ??
          mergeRequest?.last_commit?.id,
    targetRef:
      type === 'push'
        ? payload.ref
        : attrs?.target_branch ?? mergeRequest?.target_branch
          ? `refs/heads/${attrs?.target_branch ?? mergeRequest?.target_branch}`
          : undefined,
    changedPaths: type === 'push' ? changedPathsForPush({ commits: payload.commits }) : undefined,
    actor: gitLabWebhookActor(payload),
    issueNumber: issueNumber || undefined,
    commentId: attrs?.id === undefined ? undefined : String(attrs.id),
    commentBody: attrs?.note ?? undefined,
    labelName: type === 'issue_labeled' ? normalizeGitLabLabelName(payload) : undefined,
    reviewState: attrs?.state,
  };
}

function commentWithMarker(body: string, markerKey: string): string {
  return `${body}\n\n<!-- aidevos:marker:${markerKey} -->`;
}

function issueMarker(markerKey: string): string {
  return `<!-- aidevos:marker:${markerKey} -->`;
}

function changedPathsForPush(payload: WebhookActorPayload): string[] {
  return [
    ...new Set(
      (payload.commits ?? []).flatMap((commit) => [
        ...(commit.added ?? []),
        ...(commit.modified ?? []),
        ...(commit.removed ?? []),
      ]),
    ),
  ].sort();
}

function normalizeWebhookEventFields(
  eventHeader: string,
  payload: WebhookActorPayload,
): Omit<ForgeEvent, 'deliveryId' | 'forgeKind' | 'instance' | 'repoId' | 'payloadSha'> {
  const pr = payload.pull_request;
  const issue = payload.issue;
  const comment = payload.comment;
  const review = payload.review;
  let type: ForgeEvent['type'] = 'unknown';

  switch (eventHeader) {
    case 'pull_request':
      if (pr) {
        if (payload.action === 'closed' && pr.merged) type = 'review_merged';
        else if (payload.action === 'closed') type = 'review_closed';
        else type = 'review_updated';
      }
      break;
    case 'issues':
      if (payload.action === 'opened') type = 'issue_opened';
      else if (payload.action === 'labeled') type = 'issue_labeled';
      break;
    case 'issue_comment':
      if (payload.action === 'created') {
        type = issue?.pull_request ? 'review_comment_created' : 'issue_comment_created';
      }
      break;
    case 'pull_request_review':
      if (payload.action === 'submitted') type = 'review_submitted';
      break;
    case 'pull_request_review_comment':
      if (payload.action === 'created') type = 'review_comment_created';
      break;
    case 'push':
      type = 'push';
      break;
  }

  const issueNumber = issue?.number === undefined ? undefined : String(issue.number);
  const reviewId = pr?.number
    ? String(pr.number)
    : issue?.pull_request && issueNumber
      ? issueNumber
      : undefined;
  return {
    type,
    reviewId,
    headSha: type === 'push' ? payload.after : pr?.head?.sha ?? review?.commit_id,
    targetRef:
      type === 'push'
        ? payload.ref
        : pr?.base?.ref
          ? `refs/heads/${pr.base.ref}`
          : undefined,
    changedPaths: type === 'push' ? changedPathsForPush(payload) : undefined,
    actor: normalizeActorFromWebhook(payload),
    issueNumber,
    commentId: comment?.id === undefined ? undefined : String(comment.id),
    commentBody: comment?.body,
    labelName: payload.label?.name,
    reviewState: review?.state,
  };
}

function requireSuccessfulResponse(res: { status: number }, operation: string): void {
  if (res.status >= 400) {
    throw new Error(`${operation} failed (${res.status})`);
  }
}

export class GitHubForgeAdapter implements GitForgeAdapter {
  readonly kind: 'github' | 'ghe';
  private readonly tokenResolver: (repo: RepoRef) => Promise<string>;
  private readonly http: ForgeHttpClient;

  constructor(
    kind: 'github' | 'ghe',
    tokenResolver: (repo: RepoRef) => Promise<string>,
    http: ForgeHttpClient = defaultFetchClient,
    private readonly bundleResolver?: CandidateBundleResolver,
  ) {
    this.kind = kind;
    this.tokenResolver = tokenResolver;
    this.http = http;
  }

  async capabilities(_repo: RepoRef): Promise<ForgeCapabilities> {
    return {
      supportsMergeQueue: true,
      supportsExactShaCheck: true,
      supportsDraftReviews: true,
      reviewTerm: 'PR',
      supportsIssueAuthorAssociation: true,
      supportsHeadBoundReviewApproval: true,
      supportsProtectedLandingProof: true,
    };
  }

  async grant(
    repo: RepoRef,
    scope: 'clone' | 'push' | 'checks' | 'merge',
    ttlSeconds: number,
  ): Promise<CredentialHandle> {
    const token = await this.tokenResolver(repo);
    return {
      handleId: crypto.randomUUID(),
      scope,
      expiresAt: new Date(Date.now() + ttlSeconds * 1000).toISOString(),
      token,
    };
  }

  async readRef(repo: RepoRef, ref: string): Promise<string | null> {
    const token = await this.tokenResolver(repo);
    const cleanRef = ref.replace(/^refs\//, '');
    const url = `${resolveGitHubApiBase(repo)}/repos/${repo.id}/git/ref/${encodeURI(cleanRef)}`;
    const res = await this.http.request({
      url,
      method: 'GET',
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
      },
    });
    if (res.status === 404) return null;
    if (res.status >= 400) {
      throw new Error(`GitHub readRef failed (${res.status}) for ${repo.id}:${ref}`);
    }
    const data = res.json as { object?: { sha?: string } };
    return data.object?.sha ?? null;
  }

  async pushExact(input: {
    repo: RepoRef;
    ref: string;
    expected: string | null;
    head: string;
    candidate: { digest: string; uri: string };
    credential: CredentialHandle;
  }): Promise<void> {
    const current = await this.readRef(input.repo, input.ref);
    if (current !== input.expected && current !== input.head) {
      throw new Error(
        `Exact-ref precondition failed for ${input.ref}: expected ${input.expected ?? 'null'}, found ${current ?? 'null'}`,
      );
    }
    if (current === input.head) return;
    const host = /^https?:\/\//.test(input.repo.instance)
      ? input.repo.instance.replace(/\/+$/, '')
      : `https://${input.repo.instance.replace(/\/+$/, '')}`;
    await pushCandidateBundleFromStoreExact({
      bundleUri: input.candidate.uri,
      remoteUrl: `${host}/${input.repo.id}.git`,
      remoteRef: input.ref,
      expectedRemoteSha: current,
      expectedHeadSha: input.head,
      expectedBundleDigest: input.candidate.digest,
      bundleResolver: this.bundleResolver,
      username: 'x-access-token',
      token: input.credential.token,
    });
  }

  async upsertReview(intent: ReviewIntent): Promise<ReviewResult> {
    const token = await this.tokenResolver(intent.repo);
    const baseUrl = resolveGitHubApiBase(intent.repo);
    const branchName = intent.sourceRef.replace(/^refs\/heads\//, '');
    const targetBranch = intent.targetRef.replace(/^refs\/heads\//, '');
    const headers = {
      authorization: `Bearer ${token}`,
      accept: 'application/vnd.github+json',
      'content-type': 'application/json',
      'x-github-api-version': '2022-11-28',
    };

    const owner = intent.repo.id.split('/')[0] ?? '';
    const existingRes = await this.http.request({
      url: `${baseUrl}/repos/${intent.repo.id}/pulls?state=open&head=${encodeURIComponent(`${owner}:${branchName}`)}&base=${encodeURIComponent(targetBranch)}`,
      method: 'GET',
      headers,
    });

    const existingList = Array.isArray(existingRes.json) ? existingRes.json : [];
    const existing = existingList[0] as
      | { number?: number; html_url?: string; head?: { sha?: string }; state?: string }
      | undefined;

    if (existing?.number) {
      if (existing.head?.sha && existing.head.sha !== intent.expectedHeadSha) {
        throw new Error(
          `Remote PR #${existing.number} head SHA drift: expected ${intent.expectedHeadSha}, got ${existing.head.sha}`,
        );
      }
      return {
        id: String(existing.number),
        url: existing.html_url ?? '',
        sourceRef: intent.sourceRef,
        targetRef: intent.targetRef,
        headSha: existing.head?.sha ?? intent.expectedHeadSha,
        state: 'open',
      };
    }

    const createRes = await this.http.request({
      url: `${baseUrl}/repos/${intent.repo.id}/pulls`,
      method: 'POST',
      headers,
      body: JSON.stringify({
        title: intent.title,
        body: `${intent.body}\n\n<!-- aidevos-open:op=${intent.operationKey} -->`,
        head: branchName,
        base: targetBranch,
        draft: Boolean(intent.draft),
      }),
    });
    if (createRes.status >= 400) {
      throw new Error(`GitHub create PR failed (${createRes.status})`);
    }
    const created = createRes.json as { number: number; html_url: string; head?: { sha?: string } };
    return {
      id: String(created.number),
      url: created.html_url,
      sourceRef: intent.sourceRef,
      targetRef: intent.targetRef,
      headSha: created.head?.sha ?? intent.expectedHeadSha,
      state: 'open',
    };
  }

  async writeCheck(input: ExactShaCheck): Promise<void> {
    const token = await this.tokenResolver(input.repo);
    const headers = {
      authorization: `Bearer ${token}`,
      accept: 'application/vnd.github+json',
      'content-type': 'application/json',
      'x-github-api-version': '2022-11-28',
    };
    const res = await this.http.request({
      url: `${resolveGitHubApiBase(input.repo)}/repos/${input.repo.id}/check-runs`,
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: input.name,
        head_sha: input.headSha,
        status: input.status,
        conclusion: input.conclusion,
        details_url: input.detailsUrl,
        output: { title: input.name, summary: input.summary },
      }),
    });
    if (res.status < 400) return;
    if (res.status !== 403) {
      throw new Error(`GitHub writeCheck failed (${res.status})`);
    }

    const conclusion = input.conclusion as string | undefined;
    const state =
      input.status !== 'completed'
        ? 'pending'
        : conclusion === 'success'
          ? 'success'
          : conclusion === 'failure' ||
              conclusion === 'cancelled' ||
              conclusion === 'timed_out'
            ? 'failure'
            : 'error';
    const fallbackRes = await this.http.request({
      url: `${resolveGitHubApiBase(input.repo)}/repos/${input.repo.id}/statuses/${encodeURIComponent(input.headSha)}`,
      method: 'POST',
      headers,
      body: JSON.stringify({
        state,
        context: input.name,
        description: input.summary.slice(0, 140),
        target_url: input.detailsUrl,
      }),
    });
    if (fallbackRes.status >= 400) {
      throw new Error(
        `GitHub writeCheck fallback failed (check-runs=${res.status}, commit-status=${fallbackRes.status})`,
      );
    }
  }

  async enqueueMerge(input: MergeIntent): Promise<void> {
    const token = await this.tokenResolver(input.repo);
    const apiBase = resolveGitHubApiBase(input.repo);
    // Fetch PR node_id first, then invoke GitHub GraphQL enqueuePullRequest mutation
    const prRes = await this.http.request({
      url: `${apiBase}/repos/${input.repo.id}/pulls/${input.reviewId}`,
      method: 'GET',
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
      },
    });
    if (prRes.status >= 400) {
      throw new Error(`GitHub PR lookup for merge queue failed (${prRes.status})`);
    }
    const prData = prRes.json as { node_id?: string; head?: { sha?: string } };
    if (prData.head?.sha && prData.head.sha !== input.expectedHeadSha) {
      throw new Error(
        `GitHub merge queue SHA mismatch: remote=${prData.head.sha} !== expected=${input.expectedHeadSha}`,
      );
    }
    if (!prData.node_id) {
      throw new Error('GitHub PR missing GraphQL node_id for enqueuePullRequest');
    }
    const graphqlUrl =
      input.repo.forgeKind === 'github'
        ? 'https://api.github.com/graphql'
        : `${apiBase.replace(/\/api\/v3$/, '')}/api/graphql`;
    const gqlRes = await this.http.request({
      url: graphqlUrl,
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        query:
          'mutation($pullRequestId: ID!, $expectedHeadOid: GitObjectID!) { enqueuePullRequest(input: { pullRequestId: $pullRequestId, expectedHeadOid: $expectedHeadOid }) { mergeQueueEntry { id } } }',
        variables: {
          pullRequestId: prData.node_id,
          expectedHeadOid: input.expectedHeadSha,
        },
      }),
    });
    if (gqlRes.status >= 400) {
      throw new Error(`GitHub enqueuePullRequest GraphQL failed (${gqlRes.status})`);
    }
  }

  async readIssue(repo: RepoRef, issueNumber: string): Promise<ForgeIssue> {
    const token = await this.tokenResolver(repo);
    const res = await this.http.request({
      url: `${resolveGitHubApiBase(repo)}/repos/${repo.id}/issues/${encodeURIComponent(issueNumber)}`,
      method: 'GET',
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
      },
    });
    requireSuccessfulResponse(res, `GitHub readIssue ${repo.id}#${issueNumber}`);
    return normalizeIssue(res.json as RestIssue, issueNumber);
  }

  async listIssueComments(repo: RepoRef, issueNumber: string): Promise<ForgeIssueComment[]> {
    const token = await this.tokenResolver(repo);
    const headers = {
      authorization: `Bearer ${token}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
    };
    const comments: ForgeIssueComment[] = [];
    for (let page = 1; ; page += 1) {
      const res = await this.http.request({
        url: `${resolveGitHubApiBase(repo)}/repos/${repo.id}/issues/${encodeURIComponent(issueNumber)}/comments?per_page=100&page=${page}`,
        method: 'GET',
        headers,
      });
      requireSuccessfulResponse(res, `GitHub listIssueComments ${repo.id}#${issueNumber}`);
      const pageComments = Array.isArray(res.json) ? (res.json as RestIssueComment[]) : [];
      comments.push(...pageComments.map(normalizeIssueComment));
      if (pageComments.length < 100) break;
    }
    return comments;
  }

  async readActorAccess(repo: RepoRef, actor: ForgeActor | string): Promise<ForgeActorAccess> {
    const token = await this.tokenResolver(repo);
    const actorInput = typeof actor === 'string' ? { login: actor, actorType: 'unknown' as const } : actor;
    const res = await this.http.request({
      url: `${resolveGitHubApiBase(repo)}/repos/${repo.id}/collaborators/${encodeURIComponent(actorInput.login)}/permission`,
      method: 'GET',
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
      },
    });
    requireSuccessfulResponse(res, `GitHub readActorAccess ${repo.id}:${actorInput.login}`);
    const data = res.json as { permission?: string; user?: RestUser };
    const resolvedActor = normalizeActor(data.user) ?? actorInput;
    return {
      ...resolvedActor,
      permission: normalizePermission(data.permission),
    };
  }

  async upsertIssueComment(input: UpsertIssueCommentInput): Promise<ForgeIssueComment> {
    const token = await this.tokenResolver(input.repo);
    const headers = {
      authorization: `Bearer ${token}`,
      accept: 'application/vnd.github+json',
      'content-type': 'application/json',
      'x-github-api-version': '2022-11-28',
    };
    const marker = issueMarker(input.markerKey);
    const existing = (await this.listIssueComments(input.repo, input.issueNumber)).find((comment) =>
      comment.body.includes(marker),
    );
    const body = commentWithMarker(input.body, input.markerKey);

    if (existing) {
      const res = await this.http.request({
        url: `${resolveGitHubApiBase(input.repo)}/repos/${input.repo.id}/issues/comments/${encodeURIComponent(existing.id)}`,
        method: 'PATCH',
        headers,
        body: JSON.stringify({ body }),
      });
      requireSuccessfulResponse(res, `GitHub upsertIssueComment ${input.repo.id}#${input.issueNumber}`);
      return normalizeIssueComment(res.json as RestIssueComment);
    }

    const res = await this.http.request({
      url: `${resolveGitHubApiBase(input.repo)}/repos/${input.repo.id}/issues/${encodeURIComponent(input.issueNumber)}/comments`,
      method: 'POST',
      headers,
      body: JSON.stringify({ body }),
    });
    requireSuccessfulResponse(res, `GitHub upsertIssueComment ${input.repo.id}#${input.issueNumber}`);
    return normalizeIssueComment(res.json as RestIssueComment);
  }

  async setLabels(input: SetIssueLabelsInput): Promise<void> {
    const token = await this.tokenResolver(input.repo);
    const res = await this.http.request({
      url: `${resolveGitHubApiBase(input.repo)}/repos/${input.repo.id}/issues/${encodeURIComponent(input.issueNumber)}/labels`,
      method: 'PUT',
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/vnd.github+json',
        'content-type': 'application/json',
        'x-github-api-version': '2022-11-28',
      },
      body: JSON.stringify({ labels: input.labels }),
    });
    requireSuccessfulResponse(res, `GitHub setLabels ${input.repo.id}#${input.issueNumber}`);
  }

  async readReview(repo: RepoRef, reviewId: string): Promise<ForgeReviewDetail> {
    const token = await this.tokenResolver(repo);
    const res = await this.http.request({
      url: `${resolveGitHubApiBase(repo)}/repos/${repo.id}/pulls/${encodeURIComponent(reviewId)}`,
      method: 'GET',
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
      },
    });
    requireSuccessfulResponse(res, `GitHub readReview ${repo.id}#${reviewId}`);
    return normalizeReviewDetail(res.json as RestReview, reviewId);
  }

  async listReviewThreads(repo: RepoRef, reviewId: string): Promise<ForgeReviewThread[]> {
    const token = await this.tokenResolver(repo);
    const res = await this.http.request({
      url: `${resolveGitHubApiBase(repo)}/repos/${repo.id}/pulls/${encodeURIComponent(reviewId)}/comments?per_page=100`,
      method: 'GET',
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
      },
    });
    requireSuccessfulResponse(res, `GitHub listReviewThreads ${repo.id}#${reviewId}`);
    const threads = Array.isArray(res.json) ? (res.json as RestReviewThread[]) : [];
    return threads.map(normalizeReviewThread);
  }

  async closeReview(input: ForgeReviewReference): Promise<void> {
    await this.assertReviewHeadSha(input);
    const token = await this.tokenResolver(input.repo);
    const res = await this.http.request({
      url: `${resolveGitHubApiBase(input.repo)}/repos/${input.repo.id}/pulls/${encodeURIComponent(input.reviewId)}`,
      method: 'PATCH',
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/vnd.github+json',
        'content-type': 'application/json',
        'x-github-api-version': '2022-11-28',
      },
      body: JSON.stringify({ state: 'closed' }),
    });
    requireSuccessfulResponse(res, `GitHub closeReview ${input.repo.id}#${input.reviewId}`);
  }

  async markReviewReady(input: ForgeReviewReference): Promise<void> {
    await this.assertReviewHeadSha(input);
    const token = await this.tokenResolver(input.repo);
    const res = await this.http.request({
      url: `${resolveGitHubApiBase(input.repo)}/repos/${input.repo.id}/pulls/${encodeURIComponent(input.reviewId)}`,
      method: 'PATCH',
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/vnd.github+json',
        'content-type': 'application/json',
        'x-github-api-version': '2022-11-28',
      },
      body: JSON.stringify({ draft: false }),
    });
    requireSuccessfulResponse(res, `GitHub markReviewReady ${input.repo.id}#${input.reviewId}`);
  }

  private async assertReviewHeadSha(input: ForgeReviewReference): Promise<ForgeReviewDetail> {
    const review = await this.readReview(input.repo, input.reviewId);
    if (review.headSha !== input.expectedHeadSha) {
      throw new Error(
        `GitHub review #${input.reviewId} head SHA drift: expected ${input.expectedHeadSha}, got ${review.headSha}`,
      );
    }
    return review;
  }

  async verifyAndNormalizeWebhook(raw: RawWebhook): Promise<ForgeEvent> {
    const sig = raw.headers['x-hub-signature-256'] ?? '';
    const expected = `sha256=${crypto.createHmac('sha256', raw.secret).update(raw.rawBody).digest('hex')}`;
    if (!timingSafeHexEqual(sig, expected)) {
      throw new Error('Invalid GitHub/GHE webhook signature');
    }
    const eventHeader = raw.headers['x-github-event'] ?? '';
    const payload = JSON.parse(raw.rawBody) as WebhookActorPayload;
    return {
      deliveryId:
        raw.headers['x-github-delivery'] ??
        deterministicWebhookDeliveryId(this.kind, payload.repository?.full_name ?? '', eventHeader, raw.rawBody),
      forgeKind: this.kind,
      instance: payload.repository?.html_url ? new URL(payload.repository.html_url).host : 'github.com',
      repoId: payload.repository?.full_name ?? '',
      payloadSha: sha256Hex(raw.rawBody),
      ...normalizeWebhookEventFields(eventHeader, payload),
    };
  }
}

export class GitLabForgeAdapter implements GitForgeAdapter {
  readonly kind = 'gitlab' as const;
  private readonly tokenResolver: (repo: RepoRef) => Promise<string>;
  private readonly http: ForgeHttpClient;

  constructor(
    tokenResolver: (repo: RepoRef) => Promise<string>,
    http: ForgeHttpClient = defaultFetchClient,
    private readonly bundleResolver?: CandidateBundleResolver,
  ) {
    this.tokenResolver = tokenResolver;
    this.http = http;
  }

  async capabilities(_repo: RepoRef): Promise<ForgeCapabilities> {
    return {
      supportsMergeQueue: true,
      supportsExactShaCheck: true,
      supportsDraftReviews: true,
      reviewTerm: 'MR',
      supportsIssueAuthorAssociation: false,
      supportsHeadBoundReviewApproval: false,
      supportsProtectedLandingProof: true,
    };
  }

  async grant(
    repo: RepoRef,
    scope: 'clone' | 'push' | 'checks' | 'merge',
    ttlSeconds: number,
  ): Promise<CredentialHandle> {
    const token = await this.tokenResolver(repo);
    return {
      handleId: crypto.randomUUID(),
      scope,
      expiresAt: new Date(Date.now() + ttlSeconds * 1000).toISOString(),
      token,
    };
  }

  async readRef(repo: RepoRef, ref: string): Promise<string | null> {
    const token = await this.tokenResolver(repo);
    const branch = ref.replace(/^refs\/heads\//, '');
    const project = encodeURIComponent(repo.id);
    const url = `${resolveGitLabApiBase(repo)}/projects/${project}/repository/branches/${encodeURIComponent(branch)}`;
    const res = await this.http.request({
      url,
      method: 'GET',
      headers: { 'private-token': token },
    });
    if (res.status === 404) return null;
    if (res.status >= 400) {
      throw new Error(`GitLab readRef failed (${res.status})`);
    }
    const data = res.json as { commit?: { id?: string } };
    return data.commit?.id ?? null;
  }

  async pushExact(input: {
    repo: RepoRef;
    ref: string;
    expected: string | null;
    head: string;
    candidate: { digest: string; uri: string };
    credential: CredentialHandle;
  }): Promise<void> {
    const current = await this.readRef(input.repo, input.ref);
    if (current !== input.expected && current !== input.head) {
      throw new Error(
        `GitLab exact-ref precondition failed for ${input.ref}: expected ${input.expected ?? 'null'}, found ${current ?? 'null'}`,
      );
    }
    if (current === input.head) return;
    const host = /^https?:\/\//.test(input.repo.instance)
      ? input.repo.instance.replace(/\/+$/, '')
      : `https://${input.repo.instance.replace(/\/+$/, '')}`;
    await pushCandidateBundleFromStoreExact({
      bundleUri: input.candidate.uri,
      remoteUrl: `${host}/${input.repo.id}.git`,
      remoteRef: input.ref,
      expectedRemoteSha: current,
      expectedHeadSha: input.head,
      expectedBundleDigest: input.candidate.digest,
      bundleResolver: this.bundleResolver,
      username: 'oauth2',
      token: input.credential.token,
    });
  }

  async upsertReview(intent: ReviewIntent): Promise<ReviewResult> {
    const token = await this.tokenResolver(intent.repo);
    const project = encodeURIComponent(intent.repo.id);
    const baseUrl = resolveGitLabApiBase(intent.repo);
    const sourceBranch = intent.sourceRef.replace(/^refs\/heads\//, '');
    const targetBranch = intent.targetRef.replace(/^refs\/heads\//, '');
    const headers = {
      'private-token': token,
      'content-type': 'application/json',
    };

    const listRes = await this.http.request({
      url: `${baseUrl}/projects/${project}/merge_requests?state=opened&source_branch=${encodeURIComponent(sourceBranch)}&target_branch=${encodeURIComponent(targetBranch)}`,
      method: 'GET',
      headers,
    });
    const list = Array.isArray(listRes.json) ? listRes.json : [];
    const existing = list[0] as { iid?: number; web_url?: string; sha?: string } | undefined;

    if (existing?.iid) {
      if (existing.sha && existing.sha !== intent.expectedHeadSha) {
        throw new Error(
          `Remote GitLab MR !${existing.iid} head SHA drift: expected ${intent.expectedHeadSha}, got ${existing.sha}`,
        );
      }
      return {
        id: String(existing.iid),
        url: existing.web_url ?? '',
        sourceRef: intent.sourceRef,
        targetRef: intent.targetRef,
        headSha: existing.sha ?? intent.expectedHeadSha,
        state: 'open',
      };
    }

    const createRes = await this.http.request({
      url: `${baseUrl}/projects/${project}/merge_requests`,
      method: 'POST',
      headers,
      body: JSON.stringify({
        source_branch: sourceBranch,
        target_branch: targetBranch,
        title: intent.draft ? `Draft: ${intent.title}` : intent.title,
        description: `${intent.body}\n\n<!-- aidevos-open:op=${intent.operationKey} -->`,
      }),
    });
    if (createRes.status >= 400) {
      throw new Error(`GitLab create MR failed (${createRes.status})`);
    }
    const created = createRes.json as { iid: number; web_url: string; sha?: string };
    return {
      id: String(created.iid),
      url: created.web_url,
      sourceRef: intent.sourceRef,
      targetRef: intent.targetRef,
      headSha: created.sha ?? intent.expectedHeadSha,
      state: 'open',
    };
  }

  async writeCheck(input: ExactShaCheck): Promise<void> {
    const token = await this.tokenResolver(input.repo);
    const project = encodeURIComponent(input.repo.id);
    const state =
      input.status !== 'completed'
        ? 'running'
        : input.conclusion === 'success'
          ? 'success'
          : 'failed';
    const res = await this.http.request({
      url: `${resolveGitLabApiBase(input.repo)}/projects/${project}/statuses/${input.headSha}`,
      method: 'POST',
      headers: {
        'private-token': token,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        state,
        name: input.name,
        description: input.summary.slice(0, 255),
        target_url: input.detailsUrl,
      }),
    });
    if (res.status >= 400) {
      throw new Error(`GitLab writeCheck failed (${res.status})`);
    }
  }

  async enqueueMerge(input: MergeIntent): Promise<void> {
    const token = await this.tokenResolver(input.repo);
    const project = encodeURIComponent(input.repo.id);
    const res = await this.http.request({
      url: `${resolveGitLabApiBase(input.repo)}/projects/${project}/merge_requests/${input.reviewId}/merge`,
      method: 'PUT',
      headers: {
        'private-token': token,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        sha: input.expectedHeadSha,
        auto_merge: input.strategy === 'merge_train',
        squash: input.strategy === 'squash',
      }),
    });
    if (res.status >= 400) {
      throw new Error(`GitLab enqueueMerge failed (${res.status})`);
    }
  }

  async readIssue(repo: RepoRef, issueNumber: string): Promise<ForgeIssue> {
    const token = await this.tokenResolver(repo);
    const project = encodeURIComponent(repo.id);
    const res = await this.http.request({
      url: `${resolveGitLabApiBase(repo)}/projects/${project}/issues/${encodeURIComponent(issueNumber)}`,
      method: 'GET',
      headers: { 'private-token': token },
    });
    requireSuccessfulResponse(res, `GitLab readIssue ${repo.id}#${issueNumber}`);
    return normalizeGitLabIssue(res.json as GitLabIssue, issueNumber);
  }

  async listIssueComments(repo: RepoRef, issueNumber: string): Promise<ForgeIssueComment[]> {
    const token = await this.tokenResolver(repo);
    const project = encodeURIComponent(repo.id);
    const comments: ForgeIssueComment[] = [];
    for (let page = 1; ; page += 1) {
      const res = await this.http.request({
        url: `${resolveGitLabApiBase(repo)}/projects/${project}/issues/${encodeURIComponent(issueNumber)}/notes?per_page=100&page=${page}`,
        method: 'GET',
        headers: { 'private-token': token },
      });
      requireSuccessfulResponse(res, `GitLab listIssueComments ${repo.id}#${issueNumber}`);
      const pageNotes = Array.isArray(res.json) ? (res.json as GitLabNote[]) : [];
      comments.push(
        ...pageNotes.filter((note) => note.system !== true).map(normalizeGitLabIssueComment),
      );
      if (pageNotes.length < 100) break;
    }
    return comments;
  }

  async readActorAccess(repo: RepoRef, actor: ForgeActor | string): Promise<ForgeActorAccess> {
    const token = await this.tokenResolver(repo);
    const actorInput = typeof actor === 'string' ? { login: actor, actorType: 'unknown' as const } : actor;
    const project = encodeURIComponent(repo.id);
    const headers = { 'private-token': token };
    let resolvedActor = actorInput;
    let memberId = actorInput.id;

    if (memberId === undefined || !/^\d+$/.test(String(memberId))) {
      const usersRes = await this.http.request({
        url: `${resolveGitLabApiBase(repo)}/users?username=${encodeURIComponent(actorInput.login)}`,
        method: 'GET',
        headers,
      });
      requireSuccessfulResponse(usersRes, `GitLab readActorAccess lookup ${repo.id}:${actorInput.login}`);
      const users = Array.isArray(usersRes.json)
        ? (usersRes.json as GitLabUser[])
        : [];
      const normalizedLogin = actorInput.login.toLowerCase();
      const matchedUser = users.find(
        (user) => user.username?.toLowerCase() === normalizedLogin,
      );
      if (!matchedUser?.id || !/^\d+$/.test(String(matchedUser.id))) {
        return {
          ...actorInput,
          permission: 'none',
        };
      }
      resolvedActor = normalizeGitLabActor(matchedUser) ?? actorInput;
      memberId = matchedUser.id;
    }

    const res = await this.http.request({
      url: `${resolveGitLabApiBase(repo)}/projects/${project}/members/all/${encodeURIComponent(String(memberId))}`,
      method: 'GET',
      headers,
    });
    if (res.status === 404) {
      return {
        ...resolvedActor,
        permission: 'none',
      };
    }
    requireSuccessfulResponse(res, `GitLab readActorAccess ${repo.id}:${actorInput.login}`);
    const data = res.json as { username?: string; id?: number | string; access_level?: number; bot?: boolean };
    const responseActor =
      normalizeGitLabActor({
        username: data.username,
        id: data.id,
        bot: data.bot,
      }) ??
      resolvedActor;
    return {
      ...responseActor,
      permission: normalizeGitLabPermission(data.access_level, responseActor),
    };
  }

  async upsertIssueComment(input: UpsertIssueCommentInput): Promise<ForgeIssueComment> {
    const token = await this.tokenResolver(input.repo);
    const project = encodeURIComponent(input.repo.id);
    const headers = {
      'private-token': token,
      'content-type': 'application/json',
    };
    const marker = issueMarker(input.markerKey);
    const existing = (await this.listIssueComments(input.repo, input.issueNumber)).find((comment) =>
      comment.body.includes(marker),
    );
    const body = commentWithMarker(input.body, input.markerKey);

    if (existing) {
      const res = await this.http.request({
        url: `${resolveGitLabApiBase(input.repo)}/projects/${project}/issues/${encodeURIComponent(input.issueNumber)}/notes/${encodeURIComponent(existing.id)}`,
        method: 'PUT',
        headers,
        body: JSON.stringify({ body }),
      });
      requireSuccessfulResponse(res, `GitLab upsertIssueComment ${input.repo.id}#${input.issueNumber}`);
      return normalizeGitLabIssueComment(res.json as GitLabNote);
    }

    const res = await this.http.request({
      url: `${resolveGitLabApiBase(input.repo)}/projects/${project}/issues/${encodeURIComponent(input.issueNumber)}/notes`,
      method: 'POST',
      headers,
      body: JSON.stringify({ body }),
    });
    requireSuccessfulResponse(res, `GitLab upsertIssueComment ${input.repo.id}#${input.issueNumber}`);
    return normalizeGitLabIssueComment(res.json as GitLabNote);
  }

  async setLabels(input: SetIssueLabelsInput): Promise<void> {
    const token = await this.tokenResolver(input.repo);
    const project = encodeURIComponent(input.repo.id);
    const res = await this.http.request({
      url: `${resolveGitLabApiBase(input.repo)}/projects/${project}/issues/${encodeURIComponent(input.issueNumber)}`,
      method: 'PUT',
      headers: {
        'private-token': token,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ labels: input.labels }),
    });
    requireSuccessfulResponse(res, `GitLab setLabels ${input.repo.id}#${input.issueNumber}`);
  }

  async readReview(repo: RepoRef, reviewId: string): Promise<ForgeReviewDetail> {
    const token = await this.tokenResolver(repo);
    const project = encodeURIComponent(repo.id);
    const res = await this.http.request({
      url: `${resolveGitLabApiBase(repo)}/projects/${project}/merge_requests/${encodeURIComponent(reviewId)}`,
      method: 'GET',
      headers: { 'private-token': token },
    });
    requireSuccessfulResponse(res, `GitLab readReview ${repo.id}#${reviewId}`);
    return normalizeGitLabReview(res.json as GitLabReview, reviewId);
  }

  async listReviewThreads(repo: RepoRef, reviewId: string): Promise<ForgeReviewThread[]> {
    const token = await this.tokenResolver(repo);
    const project = encodeURIComponent(repo.id);
    const res = await this.http.request({
      url: `${resolveGitLabApiBase(repo)}/projects/${project}/merge_requests/${encodeURIComponent(reviewId)}/discussions`,
      method: 'GET',
      headers: { 'private-token': token },
    });
    requireSuccessfulResponse(res, `GitLab listReviewThreads ${repo.id}#${reviewId}`);
    const discussions = Array.isArray(res.json) ? (res.json as GitLabDiscussion[]) : [];
    return discussions.flatMap((discussion) => {
      const notes = discussion.notes ?? (discussion.note ? [discussion.note] : []);
      return notes
        .filter((note) => note.system !== true)
        .map((note) => normalizeGitLabReviewThread(note, discussion.resolved));
    });
  }

  async closeReview(input: ForgeReviewReference): Promise<void> {
    await this.assertReviewHeadSha(input);
    const token = await this.tokenResolver(input.repo);
    const project = encodeURIComponent(input.repo.id);
    const res = await this.http.request({
      url: `${resolveGitLabApiBase(input.repo)}/projects/${project}/merge_requests/${encodeURIComponent(input.reviewId)}`,
      method: 'PUT',
      headers: {
        'private-token': token,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ state_event: 'close' }),
    });
    requireSuccessfulResponse(res, `GitLab closeReview ${input.repo.id}#${input.reviewId}`);
  }

  async markReviewReady(input: ForgeReviewReference): Promise<void> {
    const review = await this.assertReviewHeadSha(input);
    const token = await this.tokenResolver(input.repo);
    const project = encodeURIComponent(input.repo.id);
    const res = await this.http.request({
      url: `${resolveGitLabApiBase(input.repo)}/projects/${project}/merge_requests/${encodeURIComponent(input.reviewId)}`,
      method: 'PUT',
      headers: {
        'private-token': token,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ title: review.title.replace(/^(?:Draft|WIP): /, '') }),
    });
    requireSuccessfulResponse(res, `GitLab markReviewReady ${input.repo.id}#${input.reviewId}`);
  }

  private async assertReviewHeadSha(input: ForgeReviewReference): Promise<ForgeReviewDetail> {
    const review = await this.readReview(input.repo, input.reviewId);
    if (review.headSha !== input.expectedHeadSha) {
      throw new Error(
        `GitLab review !${input.reviewId} head SHA drift: expected ${input.expectedHeadSha}, got ${review.headSha}`,
      );
    }
    return review;
  }

  async verifyAndNormalizeWebhook(raw: RawWebhook): Promise<ForgeEvent> {
    const token = raw.headers['x-gitlab-token'] ?? '';
    if (!timingSafeHexEqual(token, raw.secret)) {
      throw new Error('Invalid GitLab webhook token');
    }
    const payload = JSON.parse(raw.rawBody) as GitLabWebhookPayload;
    const eventHeader = payload.object_kind ?? '';
    let instance = 'gitlab.local';
    if (payload.project?.web_url) {
      try {
        instance = new URL(payload.project.web_url).host;
      } catch {
        instance = 'gitlab.local';
      }
    }
    return {
      deliveryId:
        raw.headers['x-gitlab-event-uuid'] ??
        deterministicWebhookDeliveryId(
          'gitlab',
          payload.project?.path_with_namespace ?? '',
          eventHeader,
          raw.rawBody,
        ),
      forgeKind: 'gitlab',
      instance,
      repoId: payload.project?.path_with_namespace ?? '',
      payloadSha: sha256Hex(raw.rawBody),
      ...normalizeGitLabWebhookEventFields(payload),
    };
  }
}

export class GiteaForgeAdapter implements GitForgeAdapter {
  readonly kind = 'gitea' as const;
  private readonly tokenResolver: (repo: RepoRef) => Promise<string>;
  private readonly http: ForgeHttpClient;

  constructor(
    tokenResolver: (repo: RepoRef) => Promise<string>,
    http: ForgeHttpClient = defaultFetchClient,
    private readonly bundleResolver?: CandidateBundleResolver,
  ) {
    this.tokenResolver = tokenResolver;
    this.http = http;
  }

  async capabilities(_repo: RepoRef): Promise<ForgeCapabilities> {
    return {
      supportsMergeQueue: false,
      supportsExactShaCheck: true,
      supportsDraftReviews: false,
      reviewTerm: 'PR',
      supportsIssueAuthorAssociation: true,
      supportsHeadBoundReviewApproval: true,
      supportsProtectedLandingProof: false,
    };
  }

  async grant(
    repo: RepoRef,
    scope: 'clone' | 'push' | 'checks' | 'merge',
    ttlSeconds: number,
  ): Promise<CredentialHandle> {
    return {
      handleId: crypto.randomUUID(),
      scope,
      expiresAt: new Date(Date.now() + ttlSeconds * 1000).toISOString(),
      token: await this.tokenResolver(repo),
    };
  }

  async readRef(repo: RepoRef, ref: string): Promise<string | null> {
    const token = await this.tokenResolver(repo);
    const branch = ref.replace(/^refs\/heads\//, '');
    const res = await this.http.request({
      url: `${resolveGiteaApiBase(repo)}/repos/${repo.id}/branches/${encodeURIComponent(branch)}`,
      method: 'GET',
      headers: { authorization: `token ${token}` },
    });
    if (res.status === 404) return null;
    if (res.status >= 400) throw new Error(`Gitea readRef failed (${res.status})`);
    const data = res.json as { commit?: { id?: string } };
    return data.commit?.id ?? null;
  }

  async pushExact(input: {
    repo: RepoRef;
    ref: string;
    expected: string | null;
    head: string;
    candidate: { digest: string; uri: string };
    credential: CredentialHandle;
  }): Promise<void> {
    const current = await this.readRef(input.repo, input.ref);
    if (current !== input.expected && current !== input.head) {
      throw new Error(`Gitea exact-ref precondition failed for ${input.ref}`);
    }
    if (current === input.head) return;
    const host = /^https?:\/\//.test(input.repo.instance)
      ? input.repo.instance.replace(/\/+$/, '')
      : `http://${input.repo.instance.replace(/\/+$/, '')}`;
    await pushCandidateBundleFromStoreExact({
      bundleUri: input.candidate.uri,
      remoteUrl: `${host}/${input.repo.id}.git`,
      remoteRef: input.ref,
      expectedRemoteSha: current,
      expectedHeadSha: input.head,
      expectedBundleDigest: input.candidate.digest,
      bundleResolver: this.bundleResolver,
      username: process.env.GITEA_USERNAME ?? input.repo.id.split('/')[0] ?? 'demo',
      token: input.credential.token,
    });
  }

  async upsertReview(intent: ReviewIntent): Promise<ReviewResult> {
    const token = await this.tokenResolver(intent.repo);
    const branch = intent.sourceRef.replace(/^refs\/heads\//, '');
    const base = intent.targetRef.replace(/^refs\/heads\//, '');
    const apiBase = resolveGiteaApiBase(intent.repo);

    // Idempotent check: look up existing open PR for (branch -> base) before creating
    const listRes = await this.http.request({
      url: `${apiBase}/repos/${intent.repo.id}/pulls?state=open&limit=50`,
      method: 'GET',
      headers: { authorization: `token ${token}` },
    });
    if (listRes.status === 200 && Array.isArray(listRes.json)) {
      const existing = (
        listRes.json as Array<{
          number: number;
          html_url: string;
          head?: { ref?: string; sha?: string };
          base?: { ref?: string };
        }>
      ).find((pr) => pr.head?.ref === branch && pr.base?.ref === base);
      if (existing) {
        if (!existing.head?.sha) {
          throw new Error(`Gitea existing PR #${existing.number} missing head.sha (fail-closed)`);
        }
        return {
          id: String(existing.number),
          url: existing.html_url,
          sourceRef: intent.sourceRef,
          targetRef: intent.targetRef,
          headSha: existing.head.sha,
          state: 'open',
        };
      }
    }

    const res = await this.http.request({
      url: `${apiBase}/repos/${intent.repo.id}/pulls`,
      method: 'POST',
      headers: {
        authorization: `token ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        title: prefixDraftTitle(intent.title, intent.draft),
        body: `${intent.body}\n\n<!-- aidevos-open:op=${intent.operationKey} -->`,
        head: branch,
        base,
      }),
    });
    if (res.status >= 400) throw new Error(`Gitea create PR failed (${res.status})`);
    const data = res.json as { number: number; html_url: string; head?: { sha?: string } };
    if (!data.head?.sha) {
      throw new Error(`Gitea create PR #${data.number} response missing head.sha (fail-closed)`);
    }
    return {
      id: String(data.number),
      url: data.html_url,
      sourceRef: intent.sourceRef,
      targetRef: intent.targetRef,
      headSha: data.head.sha,
      state: 'open',
    };
  }

  async writeCheck(input: ExactShaCheck): Promise<void> {
    const token = await this.tokenResolver(input.repo);
    const state =
      input.status !== 'completed'
        ? 'pending'
        : input.conclusion === 'success'
          ? 'success'
          : 'failure';
    const res = await this.http.request({
      url: `${resolveGiteaApiBase(input.repo)}/repos/${input.repo.id}/statuses/${input.headSha}`,
      method: 'POST',
      headers: {
        authorization: `token ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        state,
        context: input.name,
        description: input.summary,
        target_url: input.detailsUrl,
      }),
    });
    if (res.status >= 400) throw new Error(`Gitea writeCheck failed (${res.status})`);
  }

  async enqueueMerge(_input: MergeIntent): Promise<void> {
    throw new Error('Gitea does not support native merge queues; merge manually via Gitea UI');
  }

  async readIssue(repo: RepoRef, issueNumber: string): Promise<ForgeIssue> {
    const token = await this.tokenResolver(repo);
    const res = await this.http.request({
      url: `${resolveGiteaApiBase(repo)}/repos/${repo.id}/issues/${encodeURIComponent(issueNumber)}`,
      method: 'GET',
      headers: { authorization: `token ${token}` },
    });
    requireSuccessfulResponse(res, `Gitea readIssue ${repo.id}#${issueNumber}`);
    return normalizeIssue(res.json as RestIssue, issueNumber);
  }

  async listIssueComments(repo: RepoRef, issueNumber: string): Promise<ForgeIssueComment[]> {
    const token = await this.tokenResolver(repo);
    const comments: ForgeIssueComment[] = [];
    for (let page = 1; ; page += 1) {
      const res = await this.http.request({
        url: `${resolveGiteaApiBase(repo)}/repos/${repo.id}/issues/${encodeURIComponent(issueNumber)}/comments?limit=50&page=${page}`,
        method: 'GET',
        headers: { authorization: `token ${token}` },
      });
      requireSuccessfulResponse(res, `Gitea listIssueComments ${repo.id}#${issueNumber}`);
      const pageComments = Array.isArray(res.json) ? (res.json as RestIssueComment[]) : [];
      comments.push(...pageComments.map(normalizeIssueComment));
      if (pageComments.length < 50) break;
    }
    return comments;
  }

  async readActorAccess(repo: RepoRef, actor: ForgeActor | string): Promise<ForgeActorAccess> {
    const token = await this.tokenResolver(repo);
    const actorInput = typeof actor === 'string' ? { login: actor, actorType: 'unknown' as const } : actor;
    const res = await this.http.request({
      url: `${resolveGiteaApiBase(repo)}/repos/${repo.id}/collaborators/${encodeURIComponent(actorInput.login)}/permission`,
      method: 'GET',
      headers: { authorization: `token ${token}` },
    });
    requireSuccessfulResponse(res, `Gitea readActorAccess ${repo.id}:${actorInput.login}`);
    const data = res.json as { permission?: string; user?: RestUser };
    const resolvedActor = normalizeActor(data.user) ?? actorInput;
    return {
      ...resolvedActor,
      permission: normalizePermission(data.permission),
    };
  }

  async upsertIssueComment(input: UpsertIssueCommentInput): Promise<ForgeIssueComment> {
    const token = await this.tokenResolver(input.repo);
    const headers = {
      authorization: `token ${token}`,
      'content-type': 'application/json',
    };
    const marker = issueMarker(input.markerKey);
    const existing = (await this.listIssueComments(input.repo, input.issueNumber)).find((comment) =>
      comment.body.includes(marker),
    );
    const body = commentWithMarker(input.body, input.markerKey);

    if (existing) {
      const res = await this.http.request({
        url: `${resolveGiteaApiBase(input.repo)}/repos/${input.repo.id}/issues/comments/${encodeURIComponent(existing.id)}`,
        method: 'PATCH',
        headers,
        body: JSON.stringify({ body }),
      });
      requireSuccessfulResponse(res, `Gitea upsertIssueComment ${input.repo.id}#${input.issueNumber}`);
      return normalizeIssueComment(res.json as RestIssueComment);
    }

    const res = await this.http.request({
      url: `${resolveGiteaApiBase(input.repo)}/repos/${input.repo.id}/issues/${encodeURIComponent(input.issueNumber)}/comments`,
      method: 'POST',
      headers,
      body: JSON.stringify({ body }),
    });
    requireSuccessfulResponse(res, `Gitea upsertIssueComment ${input.repo.id}#${input.issueNumber}`);
    return normalizeIssueComment(res.json as RestIssueComment);
  }

  async setLabels(input: SetIssueLabelsInput): Promise<void> {
    const token = await this.tokenResolver(input.repo);
    const labelIds = await this.resolveGiteaLabelIds(input.repo, input.labels);
    const res = await this.http.request({
      url: `${resolveGiteaApiBase(input.repo)}/repos/${input.repo.id}/issues/${encodeURIComponent(input.issueNumber)}/labels`,
      method: 'PUT',
      headers: {
        authorization: `token ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ labels: labelIds }),
    });
    requireSuccessfulResponse(res, `Gitea setLabels ${input.repo.id}#${input.issueNumber}`);
  }

  async readReview(repo: RepoRef, reviewId: string): Promise<ForgeReviewDetail> {
    const token = await this.tokenResolver(repo);
    const res = await this.http.request({
      url: `${resolveGiteaApiBase(repo)}/repos/${repo.id}/pulls/${encodeURIComponent(reviewId)}`,
      method: 'GET',
      headers: { authorization: `token ${token}` },
    });
    requireSuccessfulResponse(res, `Gitea readReview ${repo.id}#${reviewId}`);
    return normalizeReviewDetail(res.json as RestReview, reviewId);
  }

  async listReviewThreads(repo: RepoRef, reviewId: string): Promise<ForgeReviewThread[]> {
    const token = await this.tokenResolver(repo);
    const threads: ForgeReviewThread[] = [];
    for (let page = 1; ; page += 1) {
      const res = await this.http.request({
        url: `${resolveGiteaApiBase(repo)}/repos/${repo.id}/pulls/${encodeURIComponent(reviewId)}/comments?limit=50&page=${page}`,
        method: 'GET',
        headers: { authorization: `token ${token}` },
      });
      requireSuccessfulResponse(res, `Gitea listReviewThreads ${repo.id}#${reviewId}`);
      const pageThreads = Array.isArray(res.json) ? (res.json as RestReviewThread[]) : [];
      threads.push(...pageThreads.map(normalizeReviewThread));
      if (pageThreads.length < 50) break;
    }
    return threads;
  }

  async closeReview(input: ForgeReviewReference): Promise<void> {
    await this.assertReviewHeadSha(input);
    const token = await this.tokenResolver(input.repo);
    const res = await this.http.request({
      url: `${resolveGiteaApiBase(input.repo)}/repos/${input.repo.id}/pulls/${encodeURIComponent(input.reviewId)}`,
      method: 'PATCH',
      headers: {
        authorization: `token ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ state: 'closed' }),
    });
    requireSuccessfulResponse(res, `Gitea closeReview ${input.repo.id}#${input.reviewId}`);
  }

  async markReviewReady(input: ForgeReviewReference): Promise<void> {
    const review = await this.assertReviewHeadSha(input);
    const token = await this.tokenResolver(input.repo);
    const res = await this.http.request({
      url: `${resolveGiteaApiBase(input.repo)}/repos/${input.repo.id}/pulls/${encodeURIComponent(input.reviewId)}`,
      method: 'PATCH',
      headers: {
        authorization: `token ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ title: review.title.replace(/^Draft: /, '') }),
    });
    requireSuccessfulResponse(res, `Gitea markReviewReady ${input.repo.id}#${input.reviewId}`);
  }

  private async assertReviewHeadSha(input: ForgeReviewReference): Promise<ForgeReviewDetail> {
    const review = await this.readReview(input.repo, input.reviewId);
    if (review.headSha !== input.expectedHeadSha) {
      throw new Error(
        `Gitea review #${input.reviewId} head SHA drift: expected ${input.expectedHeadSha}, got ${review.headSha}`,
      );
    }
    return review;
  }

  private async resolveGiteaLabelIds(repo: RepoRef, labels: string[]): Promise<number[]> {
    if (labels.length === 0) return [];

    const token = await this.tokenResolver(repo);
    const availableLabels: Array<{ id?: number | string; name?: string }> = [];
    for (let page = 1; ; page += 1) {
      const res = await this.http.request({
        url: `${resolveGiteaApiBase(repo)}/repos/${repo.id}/labels?limit=50&page=${page}`,
        method: 'GET',
        headers: { authorization: `token ${token}` },
      });
      requireSuccessfulResponse(res, `Gitea resolve labels ${repo.id}`);
      const pageLabels = Array.isArray(res.json)
        ? (res.json as Array<{ id?: number | string; name?: string }>)
        : [];
      availableLabels.push(...pageLabels);
      if (pageLabels.length < 50) break;
    }

    const labelsByName = new Map(
      availableLabels
        .filter((label): label is { id: number | string; name: string } =>
          Boolean(label.id !== undefined && label.name),
        )
        .map((label) => [label.name.toLowerCase(), label.id]),
    );
    return labels.map((label) => {
      const id = labelsByName.get(label.toLowerCase());
      if (id === undefined) {
        throw new Error(`Gitea repository ${repo.id} is missing label "${label}" (fail-closed)`);
      }
      return Number(id);
    });
  }

  async verifyAndNormalizeWebhook(raw: RawWebhook): Promise<ForgeEvent> {
    const sig = raw.headers['x-gitea-signature'] ?? '';
    const expected = crypto.createHmac('sha256', raw.secret).update(raw.rawBody).digest('hex');
    if (!timingSafeHexEqual(sig, expected)) {
      throw new Error('Invalid Gitea webhook signature');
    }
    const eventHeader = raw.headers['x-gitea-event'] ?? '';
    const payload = JSON.parse(raw.rawBody) as WebhookActorPayload;
    let instance = '127.0.0.1:3000';
    if (payload.repository?.html_url) {
      try {
        instance = new URL(payload.repository.html_url).host;
      } catch {
        // Keep fallback only if malformed
      }
    }
    return {
      deliveryId:
        raw.headers['x-gitea-delivery'] ??
        deterministicWebhookDeliveryId(
          'gitea',
          payload.repository?.full_name ?? '',
          eventHeader,
          raw.rawBody,
        ),
      forgeKind: 'gitea',
      instance,
      repoId: payload.repository?.full_name ?? '',
      payloadSha: sha256Hex(raw.rawBody),
      ...normalizeWebhookEventFields(eventHeader, payload),
    };
  }
}

export class GitForgeRegistry {
  private readonly adapters = new Map<ForgeKind, GitForgeAdapter>();

  register(adapter: GitForgeAdapter): this {
    this.adapters.set(adapter.kind, adapter);
    return this;
  }

  get(kind: ForgeKind): GitForgeAdapter {
    const adapter = this.adapters.get(kind);
    if (!adapter) {
      throw new Error(`No GitForgeAdapter registered for kind "${kind}"`);
    }
    return adapter;
  }

  listKinds(): ForgeKind[] {
    return [...this.adapters.keys()];
  }
}

export * from './git-push.js';
export * from './git-mirror-sync.js';
export * from './secret-resolver.js';

