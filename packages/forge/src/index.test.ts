import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
  createRetryingFetchClient,
  DefaultSecretResolver,
  type ForgeHttpClient,
  GitForgeRegistry,
  GiteaForgeAdapter,
  GitHubForgeAdapter,
  GitLabForgeAdapter,
  pushCandidateBundleBytesExact,
  pushCandidateBundleExact,
  pushCandidateBundleFromStoreExact,
  resolveGitHubApiBase,
  resolveGitLabApiBase,
} from './index.js';

describe('DefaultSecretResolver Vault path allowlist', () => {
  it('allows canonical mount prefixes and rejects sibling paths before fetching', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ data: { data: { token: 'project-token' } } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    ) as typeof fetch;
    const resolver = new DefaultSecretResolver(
      {
        VAULT_ADDR: 'https://vault.internal',
        VAULT_TOKEN: 'vault-token',
        VAULT_ALLOWED_PATH_PREFIXES: '/secret/forge/team-a/',
      },
      fetchImpl,
    );

    await expect(
      resolver.resolve('vault://secret/forge/team-a/project#token'),
    ).resolves.toBe('project-token');
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    await expect(
      resolver.resolve('vault://secret/forge/team-a-private/project#token'),
    ).rejects.toThrow(/not allowed by VAULT_ALLOWED_PATH_PREFIXES/i);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('fails closed when an explicitly configured allowlist has no entries', async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const resolver = new DefaultSecretResolver(
      {
        VAULT_ADDR: 'https://vault.internal',
        VAULT_TOKEN: 'vault-token',
        VAULT_ALLOWED_PATH_PREFIXES: ' , ',
      },
      fetchImpl,
    );

    await expect(
      resolver.resolve('vault://secret/forge/team-a/project#token'),
    ).rejects.toThrow(/not allowed by VAULT_ALLOWED_PATH_PREFIXES/i);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

function expectedDeliveryId(
  forgeKind: string,
  repoId: string,
  eventHeader: string,
  rawBody: string,
): string {
  return crypto
    .createHash('sha256')
    .update(`${forgeKind}:${repoId}:${eventHeader}:${rawBody}`)
    .digest('hex');
}

function restIssueComment(id: number, body: string) {
  return {
    id,
    body,
    user: { login: 'maintainer', id: 101, type: 'User' },
    html_url: `https://forge.example/issues/comments/${id}`,
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-02T00:00:00Z',
    author_association: 'MEMBER',
  };
}

function restReviewPayload() {
  return {
    id: 909,
    number: 9,
    title: 'Draft: feat: ready',
    body: 'proof',
    state: 'open',
    merged: false,
    draft: true,
    user: { login: 'maintainer', id: 101, type: 'User' },
    head: { sha: 'a'.repeat(40), ref: 'ai-delivery/o/r/g1' },
    base: { ref: 'main' },
    html_url: 'https://forge.example/pulls/9',
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-02T00:00:00Z',
  };
}

function gitLabIssuePayload() {
  return {
    id: 550,
    iid: 55,
    title: 'Broken verification',
    description: 'Verification exits before checking the candidate.',
    state: 'opened',
    author: { username: 'reporter', id: 100 },
    labels: ['bug', { title: 'triage' }],
    web_url: 'https://gitlab.corp.internal/platform/core/-/issues/55',
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-02T00:00:00Z',
  };
}

function gitLabNotePayload(id: number, body: string) {
  return {
    id,
    body,
    author: { username: 'maintainer', id: 101 },
    web_url: `https://gitlab.corp.internal/platform/core/-/issues/55#note_${id}`,
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-02T00:00:00Z',
  };
}

function gitLabReviewPayload() {
  return {
    id: 909,
    iid: 9,
    title: 'WIP: feat: ready',
    description: 'proof',
    state: 'opened',
    work_in_progress: true,
    author: { username: 'maintainer', id: 101 },
    sha: 'a'.repeat(40),
    source_branch: 'ai-delivery/o/r/g1',
    target_branch: 'main',
    web_url: 'https://gitlab.corp.internal/platform/core/-/merge_requests/9',
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-02T00:00:00Z',
  };
}

describe('@aidevos-open/forge contract tests (GitHub + GHE + GitLab + Gitea)', () => {
  it('resolves GitHub.com, GitHub Enterprise (/api/v3), and Self-Managed GitLab (/api/v4)', () => {
    expect(
      resolveGitHubApiBase({ forgeKind: 'github', instance: 'github.com', id: 'acme/api' }),
    ).toBe('https://api.github.com');
    expect(
      resolveGitHubApiBase({ forgeKind: 'ghe', instance: 'git.corp.internal', id: 'acme/api' }),
    ).toBe('https://git.corp.internal/api/v3');
    expect(
      resolveGitLabApiBase({ forgeKind: 'gitlab', instance: 'gitlab.corp.internal', id: 'platform/core' }),
    ).toBe('https://gitlab.corp.internal/api/v4');
  });

  it('verifies and normalizes GitHub/GHE and GitLab webhooks fail-closed', async () => {
    const ghe = new GitHubForgeAdapter('ghe', async () => 'tok');
    const ghBody = JSON.stringify({
      action: 'closed',
      repository: { full_name: 'core/payments', html_url: 'https://git.corp.internal/core/payments' },
      pull_request: {
        number: 42,
        merged: true,
        head: { sha: 'a'.repeat(40) },
        base: { ref: 'main' },
      },
    });
    const ghSig = `sha256=${crypto.createHmac('sha256', 'wh-secret').update(ghBody).digest('hex')}`;
    const ghEvent = await ghe.verifyAndNormalizeWebhook({
      headers: {
        'x-hub-signature-256': ghSig,
        'x-github-delivery': 'del-1',
        'x-github-event': 'pull_request',
      },
      rawBody: ghBody,
      secret: 'wh-secret',
    });
    expect(ghEvent).toMatchObject({
      forgeKind: 'ghe',
      instance: 'git.corp.internal',
      repoId: 'core/payments',
      type: 'review_merged',
      reviewId: '42',
    });

    const gitlab = new GitLabForgeAdapter(async () => 'tok');
    const glBody = JSON.stringify({
      object_kind: 'merge_request',
      project: { path_with_namespace: 'platform/orders', web_url: 'https://gitlab.corp.internal/platform/orders' },
      object_attributes: {
        iid: 19,
        action: 'merge',
        state: 'merged',
        target_branch: 'main',
        last_commit: { id: 'b'.repeat(40) },
      },
    });
    const glEvent = await gitlab.verifyAndNormalizeWebhook({
      headers: { 'x-gitlab-token': 'gl-secret', 'x-gitlab-event-uuid': 'evt-9' },
      rawBody: glBody,
      secret: 'gl-secret',
    });
    expect(glEvent).toMatchObject({
      forgeKind: 'gitlab',
      repoId: 'platform/orders',
      type: 'review_merged',
      reviewId: '19',
    });

    await expect(
      gitlab.verifyAndNormalizeWebhook({
        headers: { 'x-gitlab-token': 'wrong-token' },
        rawBody: glBody,
        secret: 'gl-secret',
      }),
    ).rejects.toThrow(/Invalid GitLab webhook token/);
  });

  it('registers all four forge kinds cleanly in GitForgeRegistry', () => {
    const registry = new GitForgeRegistry()
      .register(new GitHubForgeAdapter('github', async () => 't'))
      .register(new GitHubForgeAdapter('ghe', async () => 't'))
      .register(new GitLabForgeAdapter(async () => 't'))
      .register(new GiteaForgeAdapter(async () => 't'));

    expect(registry.listKinds()).toEqual(['github', 'ghe', 'gitlab', 'gitea']);
  });

  it('normalizes push webhooks with changedPaths across GitHub and GitLab for repo-native spec sync', async () => {
    const gh = new GitHubForgeAdapter('github', async () => 'tok');
    const ghPush = JSON.stringify({
      ref: 'refs/heads/main',
      after: 'c'.repeat(40),
      repository: { full_name: 'cmzz/open-aidevos', html_url: 'https://github.com/cmzz/open-aidevos' },
      commits: [{ added: ['openspec/changes/001-repo-native-openspec-sync/proposal.md'] }],
    });
    const ghSig = `sha256=${crypto.createHmac('sha256', 's1').update(ghPush).digest('hex')}`;
    const ghEvent = await gh.verifyAndNormalizeWebhook({
      headers: { 'x-hub-signature-256': ghSig, 'x-github-event': 'push' },
      rawBody: ghPush,
      secret: 's1',
    });
    expect(ghEvent).toMatchObject({
      type: 'push',
      headSha: 'c'.repeat(40),
      changedPaths: ['openspec/changes/001-repo-native-openspec-sync/proposal.md'],
    });

    const gl = new GitLabForgeAdapter(async () => 'tok');
    const glPush = JSON.stringify({
      object_kind: 'push',
      ref: 'refs/heads/main',
      after: 'd'.repeat(40),
      project: { path_with_namespace: 'team/repo', web_url: 'https://gitlab.corp.internal/team/repo' },
      commits: [{ modified: ['openspec/changes/002-task/tasks.md'] }],
    });
    const glEvent = await gl.verifyAndNormalizeWebhook({
      headers: { 'x-gitlab-token': 's2' },
      rawBody: glPush,
      secret: 's2',
    });
    expect(glEvent).toMatchObject({
      type: 'push',
      headSha: 'd'.repeat(40),
      changedPaths: ['openspec/changes/002-task/tasks.md'],
    });
  });

  it('012: fails closed on unsupported bundleUri and reconciles Gitea PR upserts idempotently', async () => {
    expect(() =>
      pushCandidateBundleExact({
        bundleUri: 'memory://candidate/deadbeef',
        remoteUrl: 'https://git.corp.internal/org/repo.git',
        remoteRef: 'refs/heads/ai-delivery/org/r1/g1',
        expectedRemoteSha: null,
        expectedHeadSha: 'a'.repeat(40),
      }),
    ).toThrow(/Unsupported candidate bundle URI scheme/i);

    let postCount = 0;
    const gitea = new GiteaForgeAdapter(async () => 'tok', {
      async request(req) {
        if (req.method === 'GET' && req.url.includes('/pulls?state=open')) {
          return {
            status: 200,
            json:
              postCount > 0
                ? [
                    {
                      number: 7,
                      html_url: 'http://gitea.corp.internal/demo/app/pulls/7',
                      head: { ref: 'ai-delivery/o1/r1/g1', sha: 'a'.repeat(40) },
                      base: { ref: 'main' },
                    },
                  ]
                : [],
          };
        }
        if (req.method === 'POST' && req.url.endsWith('/pulls')) {
          postCount += 1;
          return {
            status: 201,
            json: {
              number: 7,
              html_url: 'http://gitea.corp.internal/demo/app/pulls/7',
              head: { sha: 'a'.repeat(40) },
            },
          };
        }
        throw new Error(`Unexpected request: ${req.method} ${req.url}`);
      },
    });

    const intent = {
      operationKey: 'op-1',
      repo: { forgeKind: 'gitea' as const, instance: 'gitea.corp.internal', id: 'demo/app' },
      sourceRef: 'refs/heads/ai-delivery/o1/r1/g1',
      targetRef: 'refs/heads/main',
      expectedHeadSha: 'a'.repeat(40),
      title: 'feat: idempotent pr',
      body: 'proof',
    };
    const pr1 = await gitea.upsertReview(intent);
    const pr2 = await gitea.upsertReview(intent);
    expect(pr1.id).toBe('7');
    expect(pr2.id).toBe('7');
    expect(postCount).toBe(1);

    const giteaPush = JSON.stringify({
      ref: 'refs/heads/main',
      after: 'e'.repeat(40),
      repository: {
        full_name: 'demo/app',
        html_url: 'http://gitea.corp.internal:3000/demo/app',
      },
      commits: [{ added: ['openspec/changes/010-demo/proposal.md'] }],
    });
    const sig = crypto.createHmac('sha256', 'gitea-sec').update(giteaPush).digest('hex');
    const giteaEvt = await gitea.verifyAndNormalizeWebhook({
      headers: { 'x-gitea-signature': sig, 'x-gitea-event': 'push' },
      rawBody: giteaPush,
      secret: 'gitea-sec',
    });
    expect(giteaEvt).toMatchObject({
      instance: 'gitea.corp.internal:3000',
      type: 'push',
      changedPaths: ['openspec/changes/010-demo/proposal.md'],
    });
  });

  it('routes GitHub and Gitea comment webhooks strictly by their event headers', async () => {
    const github = new GitHubForgeAdapter('github', async () => 'tok');
    const githubCases = [
      {
        eventName: 'pull_request_review',
        expectedType: 'review_submitted',
        payload: {
          action: 'submitted',
          sender: { login: 'reviewer', id: 11, type: 'User' },
          repository: { full_name: 'core/payments', html_url: 'https://github.com/core/payments' },
          pull_request: {
            number: 42,
            head: { sha: 'a'.repeat(40) },
            base: { ref: 'main' },
          },
          review: { state: 'approved', user: { login: 'reviewer', type: 'User' } },
        },
      },
      {
        eventName: 'pull_request_review_comment',
        expectedType: 'review_comment_created',
        payload: {
          action: 'created',
          sender: { login: 'reviewer', id: 11, type: 'User' },
          repository: { full_name: 'core/payments', html_url: 'https://github.com/core/payments' },
          pull_request: {
            number: 42,
            head: { sha: 'a'.repeat(40) },
            base: { ref: 'main' },
          },
          comment: { id: 9001, body: 'Please fix this line', user: { login: 'reviewer', type: 'User' } },
        },
      },
      {
        eventName: 'issue_comment',
        expectedType: 'review_comment_created',
        payload: {
          action: 'created',
          sender: { login: 'reviewer', id: 11, type: 'User' },
          repository: { full_name: 'core/payments', html_url: 'https://github.com/core/payments' },
          issue: { number: 42, pull_request: {} },
          comment: { id: 9002, body: 'Review conversation', user: { login: 'reviewer', type: 'User' } },
        },
      },
      {
        eventName: 'issue_comment',
        expectedType: 'issue_comment_created',
        payload: {
          action: 'created',
          sender: { login: 'reporter', id: 12, type: 'User' },
          repository: { full_name: 'core/payments', html_url: 'https://github.com/core/payments' },
          issue: { number: 43 },
          comment: { id: 9003, body: 'Issue conversation', user: { login: 'reporter', type: 'User' } },
        },
      },
    ];

    for (const webhookCase of githubCases) {
      const rawBody = JSON.stringify(webhookCase.payload);
      const signature = `sha256=${crypto
        .createHmac('sha256', 'github-secret')
        .update(rawBody)
        .digest('hex')}`;
      const event = await github.verifyAndNormalizeWebhook({
        headers: {
          'x-hub-signature-256': signature,
          'x-github-event': webhookCase.eventName,
        },
        rawBody,
        secret: 'github-secret',
      });
      expect(event).toMatchObject({
        type: webhookCase.expectedType,
        actor: { login: webhookCase.payload.sender.login, actorType: 'human' },
        payloadSha: crypto.createHash('sha256').update(rawBody).digest('hex'),
      });
      if (webhookCase.eventName === 'pull_request_review') {
        expect(event.reviewState).toBe('approved');
      }
      if (webhookCase.payload.comment) {
        expect(event.commentId).toBe(String(webhookCase.payload.comment.id));
        expect(event.commentBody).toBe(webhookCase.payload.comment.body);
      }
    }

    const gitea = new GiteaForgeAdapter(async () => 'tok');
    const giteaCases = [
      {
        eventName: 'pull_request_review',
        expectedType: 'review_submitted',
        payload: {
          action: 'submitted',
          sender: { login: 'reviewer', id: 21, type: 'User' },
          repository: { full_name: 'demo/app', html_url: 'http://gitea.corp.internal/demo/app' },
          pull_request: {
            number: 7,
            head: { sha: 'a'.repeat(40) },
            base: { ref: 'main' },
          },
          review: { state: 'changes_requested', user: { login: 'reviewer', type: 'User' } },
        },
      },
      {
        eventName: 'pull_request_review_comment',
        expectedType: 'review_comment_created',
        payload: {
          action: 'created',
          sender: { login: 'reviewer', id: 21, type: 'User' },
          repository: { full_name: 'demo/app', html_url: 'http://gitea.corp.internal/demo/app' },
          pull_request: {
            number: 7,
            head: { sha: 'a'.repeat(40) },
            base: { ref: 'main' },
          },
          comment: { id: 7001, body: 'Please fix this line', user: { login: 'reviewer', type: 'User' } },
        },
      },
      {
        eventName: 'issue_comment',
        expectedType: 'review_comment_created',
        payload: {
          action: 'created',
          sender: { login: 'reviewer', id: 21, type: 'User' },
          repository: { full_name: 'demo/app', html_url: 'http://gitea.corp.internal/demo/app' },
          issue: { number: 7, pull_request: {} },
          comment: { id: 7002, body: 'Review conversation', user: { login: 'reviewer', type: 'User' } },
        },
      },
      {
        eventName: 'issue_comment',
        expectedType: 'issue_comment_created',
        payload: {
          action: 'created',
          sender: { login: 'reporter', id: 22, type: 'User' },
          repository: { full_name: 'demo/app', html_url: 'http://gitea.corp.internal/demo/app' },
          issue: { number: 8 },
          comment: { id: 7003, body: 'Issue conversation', user: { login: 'reporter', type: 'User' } },
        },
      },
    ];

    for (const webhookCase of giteaCases) {
      const rawBody = JSON.stringify(webhookCase.payload);
      const signature = crypto
        .createHmac('sha256', 'gitea-secret')
        .update(rawBody)
        .digest('hex');
      const event = await gitea.verifyAndNormalizeWebhook({
        headers: {
          'x-gitea-signature': signature,
          'x-gitea-event': webhookCase.eventName,
        },
        rawBody,
        secret: 'gitea-secret',
      });
      expect(event).toMatchObject({
        type: webhookCase.expectedType,
        actor: { login: webhookCase.payload.sender.login, actorType: 'human' },
        payloadSha: crypto.createHash('sha256').update(rawBody).digest('hex'),
      });
      if (webhookCase.eventName === 'pull_request_review') {
        expect(event.reviewState).toBe('changes_requested');
      }
      if (webhookCase.payload.comment) {
        expect(event.commentId).toBe(String(webhookCase.payload.comment.id));
        expect(event.commentBody).toBe(webhookCase.payload.comment.body);
      }
    }
  });

  it('normalizes issue opened and labeled events for GitHub/GHE and Gitea', async () => {
    const adapters = [
      {
        adapter: new GitHubForgeAdapter('ghe', async () => 'tok'),
        repoId: 'core/payments',
        htmlUrl: 'https://git.corp.internal/core/payments',
        sign: (body: string) =>
          `sha256=${crypto.createHmac('sha256', 'issue-secret').update(body).digest('hex')}`,
      },
      {
        adapter: new GiteaForgeAdapter(async () => 'tok'),
        repoId: 'demo/app',
        htmlUrl: 'http://gitea.corp.internal/demo/app',
        sign: (body: string) =>
          crypto.createHmac('sha256', 'issue-secret').update(body).digest('hex'),
      },
    ];

    for (const adapterCase of adapters) {
      for (const eventCase of [
        {
          action: 'opened',
          actorLogin: 'build[bot]',
          expectedType: 'issue_opened',
          expectedActorType: 'bot',
        },
        {
          action: 'labeled',
          actorLogin: 'maintainer',
          expectedType: 'issue_labeled',
          expectedActorType: 'human',
        },
      ]) {
        const rawBody = JSON.stringify({
          action: eventCase.action,
          repository: {
            full_name: adapterCase.repoId,
            html_url: adapterCase.htmlUrl,
          },
          sender: {
            login: eventCase.actorLogin,
            id: 31,
            type: eventCase.expectedActorType === 'bot' ? 'Bot' : 'User',
          },
          issue: { number: 55 },
          label: eventCase.action === 'labeled' ? { name: 'aidevos/triage' } : undefined,
        });
        const isGitHub = adapterCase.adapter instanceof GitHubForgeAdapter;
        const event = await adapterCase.adapter.verifyAndNormalizeWebhook({
          headers: isGitHub
            ? {
                'x-hub-signature-256': adapterCase.sign(rawBody),
                'x-github-event': 'issues',
              }
            : {
                'x-gitea-signature': adapterCase.sign(rawBody),
                'x-gitea-event': 'issues',
              },
          rawBody,
          secret: 'issue-secret',
        });

        expect(event).toMatchObject({
          type: eventCase.expectedType,
          issueNumber: '55',
          reviewId: undefined,
          actor: {
            login: eventCase.actorLogin,
            actorType: eventCase.expectedActorType,
          },
          payloadSha: crypto.createHash('sha256').update(rawBody).digest('hex'),
        });
        if (eventCase.action === 'labeled') {
          expect(event.labelName).toBe('aidevos/triage');
        }
      }
    }
  });

  it('uses exact deterministic SHA-256 delivery IDs when delivery headers are absent', async () => {
    const githubBody = JSON.stringify({
      ref: 'refs/heads/main',
      after: 'a'.repeat(40),
      repository: { full_name: 'core/payments', html_url: 'https://github.com/core/payments' },
    });
    const githubSignature = `sha256=${crypto
      .createHmac('sha256', 'github-secret')
      .update(githubBody)
      .digest('hex')}`;
    const github = new GitHubForgeAdapter('github', async () => 'tok');
    const githubEvent = await github.verifyAndNormalizeWebhook({
      headers: {
        'x-hub-signature-256': githubSignature,
        'x-github-event': 'push',
      },
      rawBody: githubBody,
      secret: 'github-secret',
    });
    expect(githubEvent.deliveryId).toBe(
      expectedDeliveryId('github', 'core/payments', 'push', githubBody),
    );

    const gheBody = JSON.stringify({
      ref: 'refs/heads/main',
      after: 'b'.repeat(40),
      repository: { full_name: 'core/orders', html_url: 'https://git.corp.internal/core/orders' },
    });
    const gheSignature = `sha256=${crypto
      .createHmac('sha256', 'ghe-secret')
      .update(gheBody)
      .digest('hex')}`;
    const ghe = new GitHubForgeAdapter('ghe', async () => 'tok');
    const gheEvent = await ghe.verifyAndNormalizeWebhook({
      headers: {
        'x-hub-signature-256': gheSignature,
        'x-github-event': 'push',
      },
      rawBody: gheBody,
      secret: 'ghe-secret',
    });
    expect(gheEvent.deliveryId).toBe(
      expectedDeliveryId('ghe', 'core/orders', 'push', gheBody),
    );

    const gitlabBody = JSON.stringify({
      object_kind: 'push',
      ref: 'refs/heads/main',
      after: 'c'.repeat(40),
      project: {
        path_with_namespace: 'platform/orders',
        web_url: 'https://gitlab.corp.internal/platform/orders',
      },
    });
    const gitlab = new GitLabForgeAdapter(async () => 'tok');
    const gitlabEvent = await gitlab.verifyAndNormalizeWebhook({
      headers: { 'x-gitlab-token': 'gitlab-secret' },
      rawBody: gitlabBody,
      secret: 'gitlab-secret',
    });
    expect(gitlabEvent.deliveryId).toBe(
      expectedDeliveryId('gitlab', 'platform/orders', 'push', gitlabBody),
    );

    const giteaBody = JSON.stringify({
      ref: 'refs/heads/main',
      after: 'd'.repeat(40),
      repository: {
        full_name: 'demo/app',
        html_url: 'http://gitea.corp.internal/demo/app',
      },
    });
    const giteaSignature = crypto
      .createHmac('sha256', 'gitea-secret')
      .update(giteaBody)
      .digest('hex');
    const gitea = new GiteaForgeAdapter(async () => 'tok');
    const giteaEvent = await gitea.verifyAndNormalizeWebhook({
      headers: {
        'x-gitea-signature': giteaSignature,
        'x-gitea-event': 'push',
      },
      rawBody: giteaBody,
      secret: 'gitea-secret',
    });
    expect(giteaEvent.deliveryId).toBe(
      expectedDeliveryId('gitea', 'demo/app', 'push', giteaBody),
    );
  });

  it('allows DELETE in ForgeHttpClient request typing', () => {
    const deleteRequest: Parameters<ForgeHttpClient['request']>[0] = {
      url: 'https://forge.example/api/resource/1',
      method: 'DELETE',
      headers: {},
    };
    expect(deleteRequest.method).toBe('DELETE');
  });

  it('prefixes Gitea draft PR titles exactly once', async () => {
    const createdTitles: string[] = [];
    const gitea = new GiteaForgeAdapter(async () => 'tok', {
      async request(request) {
        if (request.method === 'GET') {
          return { status: 200, json: [] };
        }
        if (request.method === 'POST' && request.url.endsWith('/pulls')) {
          const body = JSON.parse(request.body ?? '{}') as { title?: string };
          createdTitles.push(body.title ?? '');
          return {
            status: 201,
            json: {
              number: 8,
              html_url: 'http://gitea.corp.internal/demo/app/pulls/8',
              head: { sha: 'a'.repeat(40) },
            },
          };
        }
        throw new Error(`Unexpected request: ${request.method} ${request.url}`);
      },
    });
    const intent = {
      operationKey: 'op-draft',
      repo: { forgeKind: 'gitea' as const, instance: 'gitea.corp.internal', id: 'demo/app' },
      sourceRef: 'refs/heads/ai-delivery/o1/r1/g1',
      targetRef: 'refs/heads/main',
      expectedHeadSha: 'a'.repeat(40),
      body: 'proof',
      draft: true,
    };

    await gitea.upsertReview({ ...intent, title: 'feat: draft support' });
    await gitea.upsertReview({ ...intent, title: 'Draft: feat: draft support' });

    expect(createdTitles).toEqual([
      'Draft: feat: draft support',
      'Draft: feat: draft support',
    ]);
  });

  it('creates marker comments once and updates them in place across GitHub/GHE and Gitea', async () => {
    for (const kind of ['github', 'ghe', 'gitea'] as const) {
      let storedComment: ReturnType<typeof restIssueComment> | null = null;
      let postCount = 0;
      let patchCount = 0;
      const postedBodies: string[] = [];
      const patchedBodies: string[] = [];
      const http: ForgeHttpClient = {
        async request(request) {
          if (request.method === 'GET' && request.url.includes('/issues/55/comments')) {
            return { status: 200, json: storedComment ? [storedComment] : [] };
          }
          if (request.method === 'POST' && request.url.endsWith('/issues/55/comments')) {
            const body = JSON.parse(request.body ?? '{}') as { body?: string };
            postCount += 1;
            postedBodies.push(body.body ?? '');
            storedComment = restIssueComment(10, body.body ?? '');
            return { status: 201, json: storedComment };
          }
          if (request.method === 'PATCH' && request.url.includes('/issues/comments/10')) {
            const body = JSON.parse(request.body ?? '{}') as { body?: string };
            patchCount += 1;
            patchedBodies.push(body.body ?? '');
            storedComment = restIssueComment(10, body.body ?? '');
            return { status: 200, json: storedComment };
          }
          throw new Error(`Unexpected request: ${request.method} ${request.url}`);
        },
      };
      const adapter =
        kind === 'gitea'
          ? new GiteaForgeAdapter(async () => 'tok', http)
          : new GitHubForgeAdapter(kind, async () => 'tok', http);
      const repo = {
        forgeKind: kind,
        instance: 'forge.example',
        id: 'acme/api',
      } as const;
      const input = {
        repo,
        issueNumber: '55',
        markerKey: 'triage-issue-55',
        body: 'Triage card',
      };

      const created = await adapter.upsertIssueComment(input);
      const updated = await adapter.upsertIssueComment(input);

      expect(created.id).toBe('10');
      expect(updated.id).toBe('10');
      expect(postCount).toBe(1);
      expect(patchCount).toBe(1);
      expect(postedBodies).toEqual([
        'Triage card\n\n<!-- aidevos:marker:triage-issue-55 -->',
      ]);
      expect(patchedBodies).toEqual([
        'Triage card\n\n<!-- aidevos:marker:triage-issue-55 -->',
      ]);
    }
  });

  it('normalizes live actor access without trusting caller or login-suffix privilege', async () => {
    for (const kind of ['github', 'ghe', 'gitea'] as const) {
      const http: ForgeHttpClient = {
        async request(request) {
          if (request.url.includes('/collaborators/maintainer/permission')) {
            return {
              status: 200,
              json: {
                permission: 'maintain',
                user: { login: 'maintainer', id: 101, type: 'User' },
              },
            };
          }
          if (request.url.includes('/collaborators/build%5Bbot%5D/permission')) {
            return {
              status: 200,
              json: {
                permission: 'read',
                user: { login: 'build[bot]', id: 202, type: 'Bot' },
              },
            };
          }
          throw new Error(`Unexpected request: ${request.method} ${request.url}`);
        },
      };
      const adapter =
        kind === 'gitea'
          ? new GiteaForgeAdapter(async () => 'tok', http)
          : new GitHubForgeAdapter(kind, async () => 'tok', http);
      const repo = {
        forgeKind: kind,
        instance: 'forge.example',
        id: 'acme/api',
      } as const;

      const human = await adapter.readActorAccess(repo, {
        login: 'maintainer',
        actorType: 'unknown',
      });
      const bot = await adapter.readActorAccess(repo, {
        login: 'build[bot]',
        actorType: 'human',
      });

      expect(human).toEqual({
        login: 'maintainer',
        id: 101,
        actorType: 'human',
        permission: 'maintain',
      });
      expect(bot).toEqual({
        login: 'build[bot]',
        id: 202,
        actorType: 'bot',
        permission: 'read',
      });
    }
  });

  it('normalizes issue reads, comments, and exact label replacement for GitHub/GHE and Gitea', async () => {
    for (const kind of ['github', 'ghe', 'gitea'] as const) {
      let labelBody: unknown;
      const http: ForgeHttpClient = {
        async request(request) {
          if (request.method === 'GET' && request.url.endsWith('/issues/55')) {
            return {
              status: 200,
              json: {
                id: 550,
                number: 55,
                title: 'Broken verification',
                body: 'Reproduction details',
                state: 'open',
                user: { login: 'reporter', id: 301, type: 'User' },
                labels: [{ name: 'triage' }, { name: 'bug' }],
                html_url: 'https://forge.example/issues/55',
                created_at: '2026-12-01T00:00:00Z',
                updated_at: '2026-12-02T00:00:00Z',
                author_association: 'CONTRIBUTOR',
              },
            };
          }
          if (request.method === 'GET' && request.url.includes('/issues/55/comments')) {
            return { status: 200, json: [restIssueComment(11, 'Acknowledged')] };
          }
          if (request.method === 'GET' && request.url.includes('/labels?')) {
            return {
              status: 200,
              json: [
                { id: 7, name: 'bug' },
                { id: 8, name: 'triage' },
              ],
            };
          }
          if (request.method === 'PUT' && request.url.endsWith('/issues/55/labels')) {
            labelBody = JSON.parse(request.body ?? '{}');
            return { status: 200, json: [] };
          }
          throw new Error(`Unexpected request: ${request.method} ${request.url}`);
        },
      };
      const adapter =
        kind === 'gitea'
          ? new GiteaForgeAdapter(async () => 'tok', http)
          : new GitHubForgeAdapter(kind, async () => 'tok', http);
      const repo = {
        forgeKind: kind,
        instance: 'forge.example',
        id: 'acme/api',
      } as const;

      const issue = await adapter.readIssue(repo, '55');
      const comments = await adapter.listIssueComments(repo, '55');
      await adapter.setLabels({ repo, issueNumber: '55', labels: ['triage', 'bug'] });

      expect(issue).toMatchObject({
        id: '550',
        number: '55',
        title: 'Broken verification',
        state: 'open',
        author: { login: 'reporter', actorType: 'human' },
        labels: ['bug', 'triage'],
        authorAssociation: 'CONTRIBUTOR',
      });
      expect(comments).toEqual([
        {
          id: '11',
          body: 'Acknowledged',
          author: { login: 'maintainer', id: 101, actorType: 'human' },
          url: 'https://forge.example/issues/comments/11',
          createdAt: '2026-12-01T00:00:00Z',
          updatedAt: '2026-12-02T00:00:00Z',
          authorAssociation: 'MEMBER',
        },
      ]);
      expect(labelBody).toEqual(
        kind === 'gitea'
          ? { labels: [8, 7] }
          : { labels: ['triage', 'bug'] },
      );
    }
  });

  it('reads review threads and enforces exact head SHA for close and ready transitions', async () => {
    for (const kind of ['github', 'ghe', 'gitea'] as const) {
      const patchBodies: unknown[] = [];
      const http: ForgeHttpClient = {
        async request(request) {
          if (request.method === 'GET' && request.url.endsWith('/pulls/9')) {
            return { status: 200, json: restReviewPayload() };
          }
          if (request.method === 'GET' && request.url.includes('/pulls/9/comments')) {
            return {
              status: 200,
              json: [
                {
                  id: 6001,
                  body: 'This branch needs a test',
                  user: { login: 'reviewer', id: 401, type: 'User' },
                  path: 'src/index.ts',
                  line: 8,
                  side: 'RIGHT',
                  html_url: 'https://forge.example/pulls/9#discussion_r6001',
                  created_at: '2026-12-01T00:00:00Z',
                  updated_at: '2026-12-02T00:00:00Z',
                },
              ],
            };
          }
          if (request.method === 'PATCH' && request.url.endsWith('/pulls/9')) {
            patchBodies.push(JSON.parse(request.body ?? '{}'));
            return { status: 200, json: restReviewPayload() };
          }
          throw new Error(`Unexpected request: ${request.method} ${request.url}`);
        },
      };
      const adapter =
        kind === 'gitea'
          ? new GiteaForgeAdapter(async () => 'tok', http)
          : new GitHubForgeAdapter(kind, async () => 'tok', http);
      const repo = {
        forgeKind: kind,
        instance: 'forge.example',
        id: 'acme/api',
      } as const;

      const review = await adapter.readReview(repo, '9');
      const threads = await adapter.listReviewThreads(repo, '9');
      await adapter.closeReview({
        repo,
        reviewId: '9',
        expectedHeadSha: 'a'.repeat(40),
      });
      await adapter.markReviewReady({
        repo,
        reviewId: '9',
        expectedHeadSha: 'a'.repeat(40),
      });

      expect(review).toMatchObject({
        id: '9',
        state: 'open',
        draft: true,
        author: { login: 'maintainer', actorType: 'human' },
        headSha: 'a'.repeat(40),
        sourceRef: 'refs/heads/ai-delivery/o/r/g1',
        targetRef: 'refs/heads/main',
      });
      expect(threads).toEqual([
        {
          id: '6001',
          body: 'This branch needs a test',
          author: { login: 'reviewer', id: 401, actorType: 'human' },
          path: 'src/index.ts',
          line: 8,
          side: 'RIGHT',
          url: 'https://forge.example/pulls/9#discussion_r6001',
          createdAt: '2026-12-01T00:00:00Z',
          updatedAt: '2026-12-02T00:00:00Z',
        },
      ]);
      expect(patchBodies).toEqual([
        { state: 'closed' },
        kind === 'gitea' ? { title: 'feat: ready' } : { draft: false },
      ]);
      await expect(
        adapter.closeReview({
          repo,
          reviewId: '9',
          expectedHeadSha: 'b'.repeat(40),
        }),
      ).rejects.toThrow(/head SHA drift/);
    }
  });

  it('implements all nine GitLab methods with exact REST semantics and idempotent comments', async () => {
    let storedNote: ReturnType<typeof gitLabNotePayload> | null = null;
    let postCount = 0;
    let putNoteCount = 0;
    const postedBodies: string[] = [];
    const updatedBodies: string[] = [];
    const issueUpdateBodies: unknown[] = [];
    const reviewUpdateBodies: unknown[] = [];
    const http: ForgeHttpClient = {
      async request(request) {
        if (request.method === 'GET' && request.url.endsWith('/issues/55')) {
          return { status: 200, json: gitLabIssuePayload() };
        }
        if (request.method === 'GET' && request.url.includes('/issues/55/notes?')) {
          return { status: 200, json: storedNote ? [storedNote] : [] };
        }
        if (request.method === 'POST' && request.url.endsWith('/issues/55/notes')) {
          const body = JSON.parse(request.body ?? '{}') as { body?: string };
          postCount += 1;
          postedBodies.push(body.body ?? '');
          storedNote = gitLabNotePayload(10, body.body ?? '');
          return { status: 201, json: storedNote };
        }
        if (request.method === 'PUT' && request.url.endsWith('/issues/55/notes/10')) {
          const body = JSON.parse(request.body ?? '{}') as { body?: string };
          putNoteCount += 1;
          updatedBodies.push(body.body ?? '');
          storedNote = gitLabNotePayload(10, body.body ?? '');
          return { status: 200, json: storedNote };
        }
        if (request.method === 'GET' && request.url.endsWith('/users?username=owner')) {
          return {
            status: 200,
            json: [{ username: 'owner', id: 50 }],
          };
        }
        if (request.method === 'GET' && request.url.endsWith('/members/all/50')) {
          return {
            status: 200,
            json: { username: 'owner', id: 50, access_level: 50 },
          };
        }
        if (request.method === 'PUT' && request.url.endsWith('/issues/55')) {
          issueUpdateBodies.push(JSON.parse(request.body ?? '{}'));
          return { status: 200, json: gitLabIssuePayload() };
        }
        if (request.method === 'GET' && request.url.endsWith('/merge_requests/9')) {
          return { status: 200, json: gitLabReviewPayload() };
        }
        if (request.method === 'GET' && request.url.endsWith('/merge_requests/9/discussions')) {
          return {
            status: 200,
            json: [
              {
                id: 'discussion-1',
                resolved: true,
                notes: [
                  {
                    id: 6000,
                    body: 'changed the title',
                    system: true,
                    author: { username: 'maintainer', id: 101 },
                  },
                  {
                    id: 6001,
                    body: 'This branch needs a test',
                    author: { username: 'reviewer', id: 401 },
                    position: {
                      new_path: 'src/index.ts',
                      new_line: 8,
                    },
                    web_url: 'https://gitlab.corp.internal/platform/core/-/merge_requests/9#note_6001',
                    created_at: '2026-12-01T00:00:00Z',
                    updated_at: '2026-12-02T00:00:00Z',
                  },
                ],
              },
            ],
          };
        }
        if (request.method === 'PUT' && request.url.endsWith('/merge_requests/9')) {
          reviewUpdateBodies.push(JSON.parse(request.body ?? '{}'));
          return { status: 200, json: gitLabReviewPayload() };
        }
        throw new Error(`Unexpected request: ${request.method} ${request.url}`);
      },
    };
    const adapter = new GitLabForgeAdapter(async () => 'tok', http);
    const repo = {
      forgeKind: 'gitlab',
      instance: 'gitlab.corp.internal',
      id: 'platform/core',
    } as const;

    const issue = await adapter.readIssue(repo, '55');
    const initialComments = await adapter.listIssueComments(repo, '55');
    const ownerAccess = await adapter.readActorAccess(repo, 'owner');
    const input = {
      repo,
      issueNumber: '55',
      markerKey: 'triage-issue-55',
      body: 'Triage card',
    };
    const createdComment = await adapter.upsertIssueComment(input);
    const updatedComment = await adapter.upsertIssueComment(input);
    const comments = await adapter.listIssueComments(repo, '55');
    await adapter.setLabels({ repo, issueNumber: '55', labels: ['triage', 'bug'] });
    const review = await adapter.readReview(repo, '9');
    const threads = await adapter.listReviewThreads(repo, '9');
    await adapter.closeReview({
      repo,
      reviewId: '9',
      expectedHeadSha: 'a'.repeat(40),
    });
    await adapter.markReviewReady({
      repo,
      reviewId: '9',
      expectedHeadSha: 'a'.repeat(40),
    });

    expect(initialComments).toEqual([]);
    expect(issue).toMatchObject({
      id: '550',
      number: '55',
      title: 'Broken verification',
      body: 'Verification exits before checking the candidate.',
      state: 'open',
      author: { login: 'reporter', id: 100, actorType: 'human' },
      labels: ['bug', 'triage'],
    });
    expect(ownerAccess).toEqual({
      login: 'owner',
      id: 50,
      actorType: 'human',
      permission: 'admin',
    });
    expect(createdComment.id).toBe('10');
    expect(updatedComment.id).toBe('10');
    expect(postCount).toBe(1);
    expect(putNoteCount).toBe(1);
    expect(postedBodies).toEqual([
      'Triage card\n\n<!-- aidevos:marker:triage-issue-55 -->',
    ]);
    expect(updatedBodies).toEqual([
      'Triage card\n\n<!-- aidevos:marker:triage-issue-55 -->',
    ]);
    expect(comments).toHaveLength(1);
    expect(issueUpdateBodies).toEqual([{ labels: ['triage', 'bug'] }]);
    expect(review).toMatchObject({
      id: '9',
      title: 'WIP: feat: ready',
      state: 'open',
      draft: true,
      author: { login: 'maintainer', actorType: 'human' },
      headSha: 'a'.repeat(40),
      sourceRef: 'refs/heads/ai-delivery/o/r/g1',
      targetRef: 'refs/heads/main',
    });
    expect(threads).toEqual([
      {
        id: '6001',
        body: 'This branch needs a test',
        author: { login: 'reviewer', id: 401, actorType: 'human' },
        path: 'src/index.ts',
        line: 8,
        side: 'RIGHT',
        resolved: true,
        url: 'https://gitlab.corp.internal/platform/core/-/merge_requests/9#note_6001',
        createdAt: '2026-12-01T00:00:00Z',
        updatedAt: '2026-12-02T00:00:00Z',
      },
    ]);
    expect(reviewUpdateBodies).toEqual([
      { state_event: 'close' },
      { title: 'feat: ready' },
    ]);
    await expect(
      adapter.closeReview({
        repo,
        reviewId: '9',
        expectedHeadSha: 'b'.repeat(40),
      }),
    ).rejects.toThrow(/head SHA drift/);
    expect(reviewUpdateBodies).toHaveLength(2);
  });

  it('normalizes GitLab access levels and refuses bot privilege escalation', async () => {
    const accessCases = [
      { login: 'owner', accessLevel: 50, expected: 'admin', expectedActorType: 'human' },
      { login: 'maintainer', accessLevel: 40, expected: 'maintain', expectedActorType: 'human' },
      { login: 'developer', accessLevel: 30, expected: 'write', expectedActorType: 'human' },
      { login: 'reporter', accessLevel: 20, expected: 'read', expectedActorType: 'human' },
      { login: 'outsider', accessLevel: 10, expected: 'none', expectedActorType: 'human' },
      { login: 'project_bot', accessLevel: 50, expected: 'read', expectedActorType: 'bot' },
    ] as const;
    const users = accessCases.map((accessCase, index) => ({
      username: accessCase.login,
      id: index + 1,
      bot: accessCase.expectedActorType === 'bot',
    }));
    const http: ForgeHttpClient = {
      async request(request) {
        const url = new URL(request.url);
        if (request.method === 'GET' && url.pathname.endsWith('/users')) {
          const requestedLogin = url.searchParams.get('username') ?? '';
          return {
            status: 200,
            json: users.filter((user) => user.username === requestedLogin),
          };
        }
        const requestedId = Number(url.pathname.split('/').at(-1));
        const user = users.find((candidate) => candidate.id === requestedId);
        const accessCase = user
          ? accessCases.find((candidate) => candidate.login === user.username)
          : undefined;
        if (!accessCase) {
          throw new Error(`Unexpected request: ${request.method} ${request.url}`);
        }
        return {
          status: 200,
          json: {
            username: accessCase.login,
            id: user?.id,
            access_level: accessCase.accessLevel,
            bot: accessCase.expectedActorType === 'bot',
          },
        };
      },
    };
    const adapter = new GitLabForgeAdapter(async () => 'tok', http);
    const repo = {
      forgeKind: 'gitlab',
      instance: 'gitlab.corp.internal',
      id: 'platform/core',
    } as const;

    for (const accessCase of accessCases) {
      const access = await adapter.readActorAccess(repo, {
        login: accessCase.login,
        actorType: 'human',
      });
      expect(access).toMatchObject({
        login: accessCase.login,
        actorType: accessCase.expectedActorType,
        permission: accessCase.expected,
      });
    }
    expect(await adapter.capabilities(repo)).toEqual({
      supportsMergeQueue: true,
      supportsExactShaCheck: true,
      supportsDraftReviews: true,
      reviewTerm: 'MR',
      supportsIssueAuthorAssociation: false,
      supportsHeadBoundReviewApproval: false,
      supportsProtectedLandingProof: true,
    });
  });

  it('normalizes GitLab issue, note, and merge_request webhooks with actor and payload SHA', async () => {
    const adapter = new GitLabForgeAdapter(async () => 'tok');
    const project = {
      path_with_namespace: 'platform/core',
      web_url: 'https://gitlab.corp.internal/platform/core',
    };
    const webhookCases = [
      {
        name: 'issue opened',
        payload: {
          object_kind: 'issue',
          user: { username: 'project_bot', id: 31, bot: true },
          project,
          object_attributes: { iid: 55, action: 'open' },
        },
        expected: {
          type: 'issue_opened',
          issueNumber: '55',
          actor: { login: 'project_bot', id: 31, actorType: 'bot' },
        },
      },
      {
        name: 'issue labeled',
        payload: {
          object_kind: 'issue',
          user: { username: 'maintainer', id: 41 },
          project,
          object_attributes: {
            iid: 55,
            action: 'update',
            labels: [{ title: 'bug' }, { title: 'aidevos/triage' }],
          },
          changes: {
            labels: {
              previous: [{ title: 'bug' }],
              current: [{ title: 'bug' }, { title: 'aidevos/triage' }],
            },
          },
        },
        expected: {
          type: 'issue_labeled',
          issueNumber: '55',
          labelName: 'aidevos/triage',
          actor: { login: 'maintainer', id: 41, actorType: 'human' },
        },
      },
      {
        name: 'issue note',
        payload: {
          object_kind: 'note',
          user: { username: 'reporter', id: 51 },
          project,
          object_attributes: {
            id: 9001,
            note: 'Please clarify the failure.',
            noteable_type: 'Issue',
          },
          issue: { iid: 55 },
        },
        expected: {
          type: 'issue_comment_created',
          issueNumber: '55',
          commentId: '9001',
          commentBody: 'Please clarify the failure.',
          actor: { login: 'reporter', id: 51, actorType: 'human' },
        },
      },
      {
        name: 'merge request note',
        payload: {
          object_kind: 'note',
          user: { username: 'reviewer', id: 61 },
          project,
          object_attributes: {
            id: 9002,
            note: 'Add a regression test.',
            noteable_type: 'MergeRequest',
          },
          merge_request: { iid: 19 },
        },
        expected: {
          type: 'review_comment_created',
          reviewId: '19',
          commentId: '9002',
          commentBody: 'Add a regression test.',
          actor: { login: 'reviewer', id: 61, actorType: 'human' },
        },
      },
      {
        name: 'merge request updated',
        payload: {
          object_kind: 'merge_request',
          user: { username: 'maintainer', id: 41 },
          project,
          object_attributes: {
            iid: 19,
            action: 'update',
            state: 'opened',
            target_branch: 'main',
            source_branch: 'ai-delivery/o/r/g1',
            last_commit: { id: 'b'.repeat(40) },
          },
        },
        expected: {
          type: 'review_updated',
          reviewId: '19',
          headSha: 'b'.repeat(40),
          targetRef: 'refs/heads/main',
          actor: { login: 'maintainer', id: 41, actorType: 'human' },
        },
      },
      {
        name: 'merge request merged',
        payload: {
          object_kind: 'merge_request',
          user: { username: 'maintainer', id: 41 },
          project,
          object_attributes: {
            iid: 19,
            action: 'merge',
            state: 'merged',
            target_branch: 'main',
            last_commit: { id: 'c'.repeat(40) },
          },
        },
        expected: {
          type: 'review_merged',
          reviewId: '19',
          headSha: 'c'.repeat(40),
          actor: { login: 'maintainer', id: 41, actorType: 'human' },
        },
      },
    ];

    for (const webhookCase of webhookCases) {
      const rawBody = JSON.stringify(webhookCase.payload);
      const event = await adapter.verifyAndNormalizeWebhook({
        headers: {
          'x-gitlab-token': 'gitlab-secret',
          'x-gitlab-event-uuid': `delivery-${webhookCase.name}`,
        },
        rawBody,
        secret: 'gitlab-secret',
      });
      expect(event, webhookCase.name).toMatchObject({
        forgeKind: 'gitlab',
        instance: 'gitlab.corp.internal',
        repoId: 'platform/core',
        deliveryId: `delivery-${webhookCase.name}`,
        payloadSha: crypto.createHash('sha256').update(rawBody).digest('hex'),
        ...webhookCase.expected,
      });
    }
  });
});

describe('Forge production hardening', () => {
  const repo = {
    forgeKind: 'github',
    instance: 'github.com',
    id: 'acme/api',
  } as const;

  it('falls back from GitHub check runs to commit statuses for PAT access', async () => {
    const requests: Array<{ url: string; method: string; body?: string }> = [];
    const http: ForgeHttpClient = {
      async request(request) {
        requests.push({
          url: request.url,
          method: request.method,
          body: request.body,
        });
        return request.url.endsWith('/check-runs')
          ? { status: 403, json: { message: 'Resource not accessible by personal access token' } }
          : { status: 201, json: { id: 1 } };
      },
    };
    const adapter = new GitHubForgeAdapter('github', async () => 'pat', http);

    await adapter.writeCheck({
      repo,
      headSha: 'a'.repeat(40),
      name: 'verification',
      status: 'completed',
      conclusion: 'success',
      summary: 'Exact SHA verified',
      detailsUrl: 'https://evidence.example/run/1',
    });

    expect(requests).toHaveLength(2);
    expect(requests[0]).toMatchObject({
      method: 'POST',
      url: 'https://api.github.com/repos/acme/api/check-runs',
    });
    expect(JSON.parse(requests.at(0)?.body ?? '{}')).toEqual({
      name: 'verification',
      head_sha: 'a'.repeat(40),
      status: 'completed',
      conclusion: 'success',
      details_url: 'https://evidence.example/run/1',
      output: {
        title: 'verification',
        summary: 'Exact SHA verified',
      },
    });
    expect(requests[1]).toMatchObject({
      method: 'POST',
      url: `https://api.github.com/repos/acme/api/statuses/${'a'.repeat(40)}`,
    });
    expect(JSON.parse(requests.at(1)?.body ?? '{}')).toEqual({
      state: 'success',
      context: 'verification',
      description: 'Exact SHA verified',
      target_url: 'https://evidence.example/run/1',
    });
  });

  it('maps GitHub check state and conclusion to commit status state', async () => {
    const cases = [
      {
        name: 'queued without conclusion',
        status: 'queued',
        conclusion: undefined,
        expectedState: 'pending',
      },
      {
        name: 'failed completion',
        status: 'completed',
        conclusion: 'failure',
        expectedState: 'failure',
      },
      {
        name: 'cancelled completion',
        status: 'completed',
        conclusion: 'cancelled',
        expectedState: 'failure',
      },
      {
        name: 'timed out completion',
        status: 'completed',
        conclusion: 'timed_out',
        expectedState: 'failure',
      },
      {
        name: 'neutral completion',
        status: 'completed',
        conclusion: 'neutral',
        expectedState: 'error',
      },
    ] as const;

    for (const testCase of cases) {
      const bodies: unknown[] = [];
      const http: ForgeHttpClient = {
        async request(request) {
          bodies.push(JSON.parse(request.body ?? '{}'));
          return request.url.endsWith('/check-runs')
            ? { status: 403, json: null }
            : { status: 201, json: null };
        },
      };
      const adapter = new GitHubForgeAdapter('github', async () => 'pat', http);
      const input = {
        repo,
        headSha: 'b'.repeat(40),
        name: testCase.name,
        status: testCase.status,
        conclusion: testCase.conclusion,
        summary: 'x'.repeat(160),
      } as Parameters<GitHubForgeAdapter['writeCheck']>[0];

      await adapter.writeCheck(input);

      expect(bodies[1]).toMatchObject({
        state: testCase.expectedState,
        context: testCase.name,
        description: 'x'.repeat(140),
      });
    }
  });

  it('fails closed with both GitHub status codes when commit status fallback fails', async () => {
    const http: ForgeHttpClient = {
      async request(request) {
        return request.url.endsWith('/check-runs')
          ? { status: 403, json: null }
          : { status: 502, json: null };
      },
    };
    const adapter = new GitHubForgeAdapter('github', async () => 'pat', http);

    await expect(
      adapter.writeCheck({
        repo,
        headSha: 'c'.repeat(40),
        name: 'verification',
        status: 'completed',
        conclusion: 'failure',
        summary: 'Verification failed',
      }),
    ).rejects.toThrow(/check-runs=403, commit-status=502/);
  });

  it('does not use the commit status fallback for non-403 check-run failures', async () => {
    let requestCount = 0;
    const http: ForgeHttpClient = {
      async request() {
        requestCount += 1;
        return { status: 422, json: null };
      },
    };
    const adapter = new GitHubForgeAdapter('github', async () => 'pat', http);

    await expect(
      adapter.writeCheck({
        repo,
        headSha: 'd'.repeat(40),
        name: 'verification',
        status: 'completed',
        conclusion: 'success',
        summary: 'Exact SHA verified',
      }),
    ).rejects.toThrow('GitHub writeCheck failed (422)');
    expect(requestCount).toBe(1);
  });

  it('retries transient responses only for idempotent methods and bounded attempts', async () => {
    for (const method of ['GET', 'PUT', 'DELETE'] as const) {
      for (const status of [429, 502, 503, 504]) {
        let requestCount = 0;
        const delays: number[] = [];
        const client = createRetryingFetchClient(
          {
            async request() {
              requestCount += 1;
              return requestCount === 1
                ? { status, json: null, headers: { 'retry-after': '2' } }
                : { status: 200, json: { ok: true } };
            },
          },
          {
            sleep: async (delayMs) => {
              delays.push(delayMs);
            },
          },
        );

        const response = await client.request({
          url: 'https://forge.example/api/resource',
          method,
          headers: {},
        });

        expect(response.status).toBe(200);
        expect(requestCount).toBe(2);
        expect(delays).toEqual([2_000]);
      }
    }
  });

  it('caps Retry-After delays and stops after three total attempts', async () => {
    let requestCount = 0;
    const delays: number[] = [];
    const client = createRetryingFetchClient(
      {
        async request() {
          requestCount += 1;
          return { status: 503, json: null, headers: { 'retry-after': '30' } };
        },
      },
      {
        sleep: async (delayMs) => {
          delays.push(delayMs);
        },
      },
    );

    const response = await client.request({
      url: 'https://forge.example/api/resource',
      method: 'GET',
      headers: {},
    });

    expect(response.status).toBe(503);
    expect(requestCount).toBe(3);
    expect(delays).toEqual([5_000, 5_000]);
  });

  it('never retries mutations or non-transient client errors', async () => {
    for (const method of ['POST', 'PATCH'] as const) {
      let requestCount = 0;
      const client = createRetryingFetchClient({
        async request() {
          requestCount += 1;
          return { status: 503, json: null };
        },
      });

      await client.request({
        url: 'https://forge.example/api/resource',
        method,
        headers: {},
      });
      expect(requestCount).toBe(1);
    }

    let requestCount = 0;
    const client = createRetryingFetchClient({
      async request() {
        requestCount += 1;
        return { status: 403, json: null };
      },
    });
    await client.request({
      url: 'https://forge.example/api/resource',
      method: 'GET',
      headers: {},
    });
    expect(requestCount).toBe(1);
  });

  it('resolves GitLab usernames to exact case-insensitive numeric user IDs', async () => {
    const requests: string[] = [];
    const http: ForgeHttpClient = {
      async request(request) {
        requests.push(request.url);
        if (request.url.includes('/users?username=')) {
          return {
            status: 200,
            json: [
              { username: 'dev.user-other', id: 9 },
              { username: 'DEV.USER', id: 42 },
            ],
          };
        }
        return {
          status: 200,
          json: { username: 'DEV.USER', id: 42, access_level: 30 },
        };
      },
    };
    const adapter = new GitLabForgeAdapter(async () => 'token', http);
    const gitLabRepo = {
      forgeKind: 'gitlab',
      instance: 'gitlab.corp.internal',
      id: 'platform/core',
    } as const;

    const access = await adapter.readActorAccess(gitLabRepo, {
      login: 'dev.user',
      id: 'external-id',
      actorType: 'human',
    });

    expect(access).toEqual({
      login: 'DEV.USER',
      id: 42,
      actorType: 'human',
      permission: 'write',
    });
    expect(requests).toEqual([
      'https://gitlab.corp.internal/api/v4/users?username=dev.user',
      'https://gitlab.corp.internal/api/v4/projects/platform%2Fcore/members/all/42',
    ]);
  });

  it('returns none without a membership lookup when GitLab has no exact user', async () => {
    const requests: string[] = [];
    const http: ForgeHttpClient = {
      async request(request) {
        requests.push(request.url);
        return {
          status: 200,
          json: [{ username: 'dev.user-other', id: 9 }],
        };
      },
    };
    const adapter = new GitLabForgeAdapter(async () => 'token', http);
    const gitLabRepo = {
      forgeKind: 'gitlab',
      instance: 'gitlab.corp.internal',
      id: 'platform/core',
    } as const;

    const access = await adapter.readActorAccess(gitLabRepo, 'dev.user');

    expect(access).toEqual({
      login: 'dev.user',
      actorType: 'unknown',
      permission: 'none',
    });
    expect(requests).toEqual([
      'https://gitlab.corp.internal/api/v4/users?username=dev.user',
    ]);
  });

  it('returns none for GitLab membership 404 responses and bypasses lookup for numeric IDs', async () => {
    const requests: string[] = [];
    const http: ForgeHttpClient = {
      async request(request) {
        requests.push(request.url);
        return { status: 404, json: { message: '404 Not found' } };
      },
    };
    const adapter = new GitLabForgeAdapter(async () => 'token', http);
    const gitLabRepo = {
      forgeKind: 'gitlab',
      instance: 'gitlab.corp.internal',
      id: 'platform/core',
    } as const;

    const access = await adapter.readActorAccess(gitLabRepo, {
      login: 'missing',
      id: 77,
      actorType: 'human',
    });

    expect(access).toEqual({
      login: 'missing',
      id: 77,
      actorType: 'human',
      permission: 'none',
    });
    expect(requests).toEqual([
      'https://gitlab.corp.internal/api/v4/projects/platform%2Fcore/members/all/77',
    ]);
  });
});

describe('candidate bundle object-store transport', () => {
  function git(cwd: string, args: string[]): string {
    return execFileSync(
      'git',
      [
        '-c',
        'safe.directory=*',
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'user.name=aidevos-open-test',
        '-c',
        'user.email=test@aidevos-open.local',
        ...args,
      ],
      {
        cwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    ).trim();
  }

  function createBundleFixture(rootDir: string) {
    const sourceDir = path.join(rootDir, 'source');
    const remoteDir = path.join(rootDir, 'remote.git');
    fs.mkdirSync(sourceDir, { recursive: true });
    git(sourceDir, ['init', '-b', 'main']);
    fs.writeFileSync(path.join(sourceDir, 'README.md'), 'candidate\n');
    git(sourceDir, ['add', '-A']);
    git(sourceDir, ['commit', '--no-gpg-sign', '-m', 'candidate']);
    const headSha = git(sourceDir, ['rev-parse', 'HEAD']);
    const bundlePath = path.join(rootDir, 'candidate.bundle');
    git(sourceDir, ['bundle', 'create', bundlePath, 'HEAD']);
    git(rootDir, ['init', '--bare', remoteDir]);
    const bundleBytes = fs.readFileSync(bundlePath);
    const bundleDigest = crypto.createHash('sha256').update(bundleBytes).digest('hex');
    return { sourceDir, remoteDir, bundlePath, bundleBytes, bundleDigest, headSha };
  }

  it('pushes resolved bytes only after exact digest and HEAD verification', async () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-forge-bundle-'));
    try {
      const fixture = createBundleFixture(rootDir);
      const remoteRef = 'refs/heads/ai-delivery/org/run/g1';
      const resolver = vi.fn(async () => fixture.bundleBytes);

      await pushCandidateBundleFromStoreExact({
        bundleUri: 's3://candidate-store/bundles/run-g1.bundle',
        remoteUrl: fixture.remoteDir,
        remoteRef,
        expectedRemoteSha: null,
        expectedHeadSha: fixture.headSha,
        expectedBundleDigest: fixture.bundleDigest,
        bundleResolver: resolver,
      });

      expect(resolver).toHaveBeenCalledWith(
        's3://candidate-store/bundles/run-g1.bundle',
        fixture.bundleDigest,
      );
      expect(git(rootDir, ['--git-dir', fixture.remoteDir, 'rev-parse', remoteRef])).toBe(
        fixture.headSha,
      );

      expect(() =>
        pushCandidateBundleBytesExact({
          bundleBytes: fixture.bundleBytes,
          remoteUrl: fixture.remoteDir,
          remoteRef: 'refs/heads/ai-delivery/org/run/bad-digest',
          expectedRemoteSha: null,
          expectedHeadSha: fixture.headSha,
          expectedBundleDigest: '0'.repeat(64),
        }),
      ).toThrow(/bundle digest mismatch/i);

      expect(() =>
        pushCandidateBundleBytesExact({
          bundleBytes: fixture.bundleBytes,
          remoteUrl: fixture.remoteDir,
          remoteRef: 'refs/heads/ai-delivery/org/run/bad-head',
          expectedRemoteSha: null,
          expectedHeadSha: 'b'.repeat(40),
          expectedBundleDigest: fixture.bundleDigest,
        }),
      ).toThrow(/bundle HEAD mismatch/i);
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  it('fails closed for non-file bundles without a resolver', async () => {
    await expect(
      pushCandidateBundleFromStoreExact({
        bundleUri: 's3://candidate-store/bundles/run-g1.bundle',
        remoteUrl: '/tmp/unused-remote.git',
        remoteRef: 'refs/heads/ai-delivery/org/run/g1',
        expectedRemoteSha: null,
        expectedHeadSha: 'a'.repeat(40),
        expectedBundleDigest: '0'.repeat(64),
      }),
    ).rejects.toThrow(/bundle resolver missing/i);
  });

  it('uses an s3 bundle resolver in GitHubForgeAdapter.pushExact', async () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-forge-adapter-'));
    try {
      const fixture = createBundleFixture(rootDir);
      const gitConfigPath = path.join(rootDir, 'gitconfig');
      fs.writeFileSync(
        gitConfigPath,
        [
          `[url "${pathToFileURL(fixture.remoteDir).href}"]`,
          '    insteadOf = https://github.com/acme/app.git',
          '',
        ].join('\n'),
      );
      vi.stubEnv('GIT_CONFIG_GLOBAL', gitConfigPath);
      vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');

      const resolver = vi.fn(async () => fixture.bundleBytes);
      const http: ForgeHttpClient = {
        request: async () => ({ status: 404, json: null }),
      };
      const adapter = new GitHubForgeAdapter(
        'github',
        async () => 'unused-token',
        http,
        resolver,
      );

      await adapter.pushExact({
        repo: { forgeKind: 'github', instance: 'github.com', id: 'acme/app' },
        ref: 'refs/heads/ai-delivery/acme/run/g1',
        expected: null,
        head: fixture.headSha,
        candidate: {
          digest: fixture.bundleDigest,
          uri: 's3://candidate-store/bundles/run-g1.bundle',
        },
        credential: {
          handleId: 'credential-1',
          scope: 'push',
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          token: 'forge-token',
        },
      });

      expect(resolver).toHaveBeenCalledWith(
        's3://candidate-store/bundles/run-g1.bundle',
        fixture.bundleDigest,
      );
      expect(
        git(rootDir, [
          '--git-dir',
          fixture.remoteDir,
          'rev-parse',
          'refs/heads/ai-delivery/acme/run/g1',
        ]),
      ).toBe(fixture.headSha);
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });
});
