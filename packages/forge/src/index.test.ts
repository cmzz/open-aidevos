import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  type ForgeHttpClient,
  GitForgeRegistry,
  GiteaForgeAdapter,
  GitHubForgeAdapter,
  GitLabForgeAdapter,
  pushCandidateBundleExact,
  resolveGitHubApiBase,
  resolveGitLabApiBase,
} from './index.js';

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
        payload: {
          action: 'submitted',
          repository: { full_name: 'core/payments', html_url: 'https://github.com/core/payments' },
          pull_request: {
            number: 42,
            head: { sha: 'a'.repeat(40) },
            base: { ref: 'main' },
          },
        },
      },
      {
        eventName: 'pull_request_review_comment',
        payload: {
          action: 'created',
          repository: { full_name: 'core/payments', html_url: 'https://github.com/core/payments' },
          pull_request: {
            number: 42,
            head: { sha: 'a'.repeat(40) },
            base: { ref: 'main' },
          },
        },
      },
      {
        eventName: 'issue_comment',
        payload: {
          action: 'created',
          repository: { full_name: 'core/payments', html_url: 'https://github.com/core/payments' },
          issue: { number: 42, pull_request: {} },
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
      expect(event.type).toBe('unknown');
    }

    const gitea = new GiteaForgeAdapter(async () => 'tok');
    const giteaCases = [
      {
        eventName: 'pull_request_review',
        payload: {
          action: 'submitted',
          repository: { full_name: 'demo/app', html_url: 'http://gitea.corp.internal/demo/app' },
          pull_request: {
            number: 7,
            head: { sha: 'a'.repeat(40) },
            base: { ref: 'main' },
          },
        },
      },
      {
        eventName: 'pull_request_review_comment',
        payload: {
          action: 'created',
          repository: { full_name: 'demo/app', html_url: 'http://gitea.corp.internal/demo/app' },
          pull_request: {
            number: 7,
            head: { sha: 'a'.repeat(40) },
            base: { ref: 'main' },
          },
        },
      },
      {
        eventName: 'issue_comment',
        payload: {
          action: 'created',
          repository: { full_name: 'demo/app', html_url: 'http://gitea.corp.internal/demo/app' },
          issue: { number: 7, pull_request: {} },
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
      expect(event.type).toBe('unknown');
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
});
