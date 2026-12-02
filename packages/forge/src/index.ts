import crypto from 'node:crypto';
import type {
  CredentialHandle,
  ExactShaCheck,
  ForgeCapabilities,
  ForgeEvent,
  ForgeKind,
  GitForgeAdapter,
  MergeIntent,
  RawWebhook,
  RepoRef,
  ReviewIntent,
  ReviewResult,
} from '@aidevos-open/contracts';
import { pushCandidateBundleExact } from './git-push.js';

export interface ForgeHttpClient {
  request(input: {
    url: string;
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    headers: Record<string, string>;
    body?: string;
  }): Promise<{ status: number; json: unknown }>;
}

const defaultFetchClient: ForgeHttpClient = {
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
    return { status: res.status, json };
  },
};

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

export class GitHubForgeAdapter implements GitForgeAdapter {
  readonly kind: 'github' | 'ghe';
  private readonly tokenResolver: (repo: RepoRef) => Promise<string>;
  private readonly http: ForgeHttpClient;

  constructor(
    kind: 'github' | 'ghe',
    tokenResolver: (repo: RepoRef) => Promise<string>,
    http: ForgeHttpClient = defaultFetchClient,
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
    pushCandidateBundleExact({
      bundleUri: input.candidate.uri,
      remoteUrl: `${host}/${input.repo.id}.git`,
      remoteRef: input.ref,
      expectedRemoteSha: current,
      expectedHeadSha: input.head,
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
    const res = await this.http.request({
      url: `${resolveGitHubApiBase(input.repo)}/repos/${input.repo.id}/check-runs`,
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/vnd.github+json',
        'content-type': 'application/json',
        'x-github-api-version': '2022-11-28',
      },
      body: JSON.stringify({
        name: input.name,
        head_sha: input.headSha,
        status: input.status,
        conclusion: input.conclusion,
        details_url: input.detailsUrl,
        output: { title: input.name, summary: input.summary },
      }),
    });
    if (res.status >= 400) {
      throw new Error(`GitHub writeCheck failed (${res.status})`);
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

  async verifyAndNormalizeWebhook(raw: RawWebhook): Promise<ForgeEvent> {
    const sig = raw.headers['x-hub-signature-256'] ?? '';
    const expected = `sha256=${crypto.createHmac('sha256', raw.secret).update(raw.rawBody).digest('hex')}`;
    if (!timingSafeHexEqual(sig, expected)) {
      throw new Error('Invalid GitHub/GHE webhook signature');
    }
    const eventHeader = raw.headers['x-github-event'] ?? '';
    const payload = JSON.parse(raw.rawBody) as {
      action?: string;
      ref?: string;
      after?: string;
      commits?: Array<{ added?: string[]; modified?: string[]; removed?: string[] }>;
      repository?: { full_name?: string; html_url?: string };
      pull_request?: {
        number?: number;
        merged?: boolean;
        head?: { sha?: string };
        base?: { ref?: string };
      };
    };
    const pr = payload.pull_request;
    let type: ForgeEvent['type'] = 'unknown';
    let changedPaths: string[] | undefined;

    switch (eventHeader) {
      case 'pull_request':
        if (pr) {
          if (payload.action === 'closed' && pr.merged) type = 'review_merged';
          else if (payload.action === 'closed') type = 'review_closed';
          else type = 'review_updated';
        }
        break;
      case 'push':
        type = 'push';
        changedPaths = [
          ...new Set(
            (payload.commits ?? []).flatMap((commit) => [
              ...(commit.added ?? []),
              ...(commit.modified ?? []),
              ...(commit.removed ?? []),
            ]),
          ),
        ].sort();
        break;
    }
    return {
      deliveryId:
        raw.headers['x-github-delivery'] ??
        deterministicWebhookDeliveryId(this.kind, payload.repository?.full_name ?? '', eventHeader, raw.rawBody),
      forgeKind: this.kind,
      instance: payload.repository?.html_url ? new URL(payload.repository.html_url).host : 'github.com',
      repoId: payload.repository?.full_name ?? '',
      type,
      reviewId: pr?.number ? String(pr.number) : undefined,
      headSha: type === 'push' ? payload.after : pr?.head?.sha,
      targetRef:
        type === 'push'
          ? payload.ref
          : pr?.base?.ref
            ? `refs/heads/${pr.base.ref}`
            : undefined,
      changedPaths,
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
    pushCandidateBundleExact({
      bundleUri: input.candidate.uri,
      remoteUrl: `${host}/${input.repo.id}.git`,
      remoteRef: input.ref,
      expectedRemoteSha: current,
      expectedHeadSha: input.head,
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

  async verifyAndNormalizeWebhook(raw: RawWebhook): Promise<ForgeEvent> {
    const token = raw.headers['x-gitlab-token'] ?? '';
    if (!timingSafeHexEqual(token, raw.secret)) {
      throw new Error('Invalid GitLab webhook token');
    }
    const payload = JSON.parse(raw.rawBody) as {
      object_kind?: string;
      ref?: string;
      after?: string;
      commits?: Array<{ added?: string[]; modified?: string[]; removed?: string[] }>;
      project?: { path_with_namespace?: string; web_url?: string };
      object_attributes?: {
        iid?: number;
        action?: string;
        state?: string;
        target_branch?: string;
        last_commit?: { id?: string };
      };
    };
    const attrs = payload.object_attributes;
    const eventHeader = payload.object_kind ?? '';
    let type: ForgeEvent['type'] = 'unknown';
    let changedPaths: string[] | undefined;

    switch (eventHeader) {
      case 'merge_request':
        if (attrs) {
          if (attrs.action === 'merge' || attrs.state === 'merged') type = 'review_merged';
          else if (attrs.action === 'close' || attrs.state === 'closed') type = 'review_closed';
          else type = 'review_updated';
        }
        break;
      case 'push':
        type = 'push';
        changedPaths = [
          ...new Set(
            (payload.commits ?? []).flatMap((commit) => [
              ...(commit.added ?? []),
              ...(commit.modified ?? []),
              ...(commit.removed ?? []),
            ]),
          ),
        ].sort();
        break;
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
      instance: payload.project?.web_url ? new URL(payload.project.web_url).host : 'gitlab.local',
      repoId: payload.project?.path_with_namespace ?? '',
      type,
      reviewId: attrs?.iid ? String(attrs.iid) : undefined,
      headSha: attrs?.last_commit?.id ?? (type === 'push' ? payload.after : undefined),
      targetRef: attrs?.target_branch
        ? `refs/heads/${attrs.target_branch}`
        : type === 'push'
          ? payload.ref
          : undefined,
      changedPaths,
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
    pushCandidateBundleExact({
      bundleUri: input.candidate.uri,
      remoteUrl: `${host}/${input.repo.id}.git`,
      remoteRef: input.ref,
      expectedRemoteSha: current,
      expectedHeadSha: input.head,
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

  async verifyAndNormalizeWebhook(raw: RawWebhook): Promise<ForgeEvent> {
    const sig = raw.headers['x-gitea-signature'] ?? '';
    const expected = crypto.createHmac('sha256', raw.secret).update(raw.rawBody).digest('hex');
    if (!timingSafeHexEqual(sig, expected)) {
      throw new Error('Invalid Gitea webhook signature');
    }
    const eventHeader = raw.headers['x-gitea-event'] ?? '';
    const payload = JSON.parse(raw.rawBody) as {
      action?: string;
      ref?: string;
      after?: string;
      commits?: Array<{ added?: string[]; modified?: string[]; removed?: string[] }>;
      repository?: { full_name?: string; html_url?: string };
      pull_request?: {
        number?: number;
        merged?: boolean;
        head?: { sha?: string };
        base?: { ref?: string };
      };
    };
    const pr = payload.pull_request;
    let type: ForgeEvent['type'] = 'unknown';
    let changedPaths: string[] | undefined;

    switch (eventHeader) {
      case 'pull_request':
        if (pr) {
          if (payload.action === 'closed' && pr.merged) type = 'review_merged';
          else if (payload.action === 'closed') type = 'review_closed';
          else type = 'review_updated';
        }
        break;
      case 'push':
        type = 'push';
        changedPaths = [
          ...new Set(
            (payload.commits ?? []).flatMap((commit) => [
              ...(commit.added ?? []),
              ...(commit.modified ?? []),
              ...(commit.removed ?? []),
            ]),
          ),
        ].sort();
        break;
    }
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
      type,
      reviewId: pr?.number ? String(pr.number) : undefined,
      headSha: type === 'push' ? payload.after : pr?.head?.sha,
      targetRef:
        type === 'push'
          ? payload.ref
          : pr?.base?.ref
            ? `refs/heads/${pr.base.ref}`
            : undefined,
      changedPaths,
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

