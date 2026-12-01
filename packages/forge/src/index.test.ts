import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  GitForgeRegistry,
  GiteaForgeAdapter,
  GitHubForgeAdapter,
  GitLabForgeAdapter,
  pushCandidateBundleExact,
  resolveGitHubApiBase,
  resolveGitLabApiBase,
} from './index.js';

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
      headers: { 'x-hub-signature-256': ghSig, 'x-github-delivery': 'del-1' },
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
      headers: { 'x-hub-signature-256': ghSig },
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
      headers: { 'x-gitea-signature': sig },
      rawBody: giteaPush,
      secret: 'gitea-sec',
    });
    expect(giteaEvt.instance).toBe('gitea.corp.internal:3000');
  });
});
