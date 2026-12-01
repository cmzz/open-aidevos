import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  GitForgeRegistry,
  GiteaForgeAdapter,
  GitHubForgeAdapter,
  GitLabForgeAdapter,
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
});
