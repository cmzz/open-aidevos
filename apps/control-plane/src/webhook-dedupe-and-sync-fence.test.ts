import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Pool } from 'pg';
import { describe, expect, it } from 'vitest';
import {
  buildControlPlaneApp,
  findReviewMergedMatch,
  type ReviewMergedRunCandidate,
} from './app.js';
import { InMemorySpecStore } from './spec-sync-service.js';

function signedGitHubWebhook(body: string, deliveryId: string, secret: string) {
  const signature = `sha256=${crypto
    .createHmac('sha256', secret)
    .update(body)
    .digest('hex')}`;
  return {
    headers: {
      'content-type': 'application/json',
      'x-hub-signature-256': signature,
      'x-github-delivery': deliveryId,
    },
    payload: body,
  };
}

describe('control-plane webhook dedupe and sync fences', () => {
  it('claims duplicate webhook deliveries atomically through audit_events in PG mode', async () => {
    const eventKeys = new Set<string>();
    let insertAttempts = 0;
    const client = {
      async query(text: string, values: unknown[] = []) {
        if (text.includes('INSERT INTO audit_events')) {
          insertAttempts += 1;
          const eventKey = `${String(values[0])}:${String(values[1])}`;
          const inserted = !eventKeys.has(eventKey);
          eventKeys.add(eventKey);
          return {
            rows: inserted ? [{ id: eventKeys.size }] : [],
            rowCount: inserted ? 1 : 0,
          };
        }
        return { rows: [], rowCount: 0 };
      },
      release() {
        return undefined;
      },
    };
    const pool = {
      connect: async () => client,
    } as unknown as Pool;
    const specStore = new InMemorySpecStore();
    await specStore.createProject({
      orgId: '10000000-0000-0000-0000-000000000001',
      id: '20000000-0000-0000-0000-000000000002',
      forgeKind: 'github',
      forgeInstance: 'github.com',
      forgeRepoId: 'acme/service',
      defaultBranch: 'main',
      forgeSecretRef: '',
    });
    const app = buildControlPlaneApp({
      authMode: 'dev',
      pool,
      specStore,
      webhookSecrets: { github: 'webhook-secret' },
    });
    const body = JSON.stringify({
      ref: 'refs/heads/main',
      after: 'a'.repeat(40),
      repository: {
        full_name: 'acme/service',
        html_url: 'https://github.com/acme/service',
      },
      commits: [],
    });
    const webhook = signedGitHubWebhook(body, 'delivery-pg-1', 'webhook-secret');

    try {
      const first = await app.inject({
        method: 'POST',
        url: '/api/v1/webhooks/github',
        headers: webhook.headers,
        payload: webhook.payload,
      });
      const duplicate = await app.inject({
        method: 'POST',
        url: '/api/v1/webhooks/github',
        headers: webhook.headers,
        payload: webhook.payload,
      });

      expect(first.statusCode).toBe(200);
      expect(first.json().accepted).toBe(true);
      expect(first.json().deduplicated).toBeUndefined();
      expect(duplicate.statusCode).toBe(200);
      expect(duplicate.json()).toMatchObject({
        accepted: true,
        deduplicated: true,
        synced: false,
      });
      expect(eventKeys).toEqual(
        new Set(['10000000-0000-0000-0000-000000000001:webhook:github:acme/service:delivery-pg-1']),
      );
      expect(insertAttempts).toBe(2);
    } finally {
      await app.close();
    }
  });

  it('ignores non-default-branch OpenSpec pushes and still syncs the default branch', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-webhook-fence-'));
    const repoDir = path.join(tmpDir, 'repo');
    const changeDir = path.join(repoDir, 'openspec', 'changes', '028a3-webhook-fence');
    fs.mkdirSync(changeDir, { recursive: true });
    fs.writeFileSync(
      path.join(changeDir, 'proposal.md'),
      '# Proposal: Webhook Fence\n\n## Target Paths\n- `src/app.ts`\n',
    );
    const app = buildControlPlaneApp({
      authMode: 'dev',
      objectStoreRoot: path.join(tmpDir, 'objects'),
      webhookSecrets: { github: 'webhook-secret' },
    });

    try {
      const project = (
        await app.inject({
          method: 'POST',
          url: '/api/v1/projects',
          payload: {
            forgeKind: 'github',
            forgeInstance: 'github.com',
            forgeRepoId: 'acme/webhook-fence',
            defaultBranch: 'main',
            localRepoPath: repoDir,
          },
        })
      ).json();
      const pushPayload = (targetRef: string, deliveryId: string) =>
        signedGitHubWebhook(
          JSON.stringify({
            ref: targetRef,
            after: deliveryId === 'delivery-branch-1' ? '1'.repeat(40) : '2'.repeat(40),
            repository: {
              full_name: 'acme/webhook-fence',
              html_url: 'https://github.com/acme/webhook-fence',
            },
            commits: [
              { modified: ['openspec/changes/028a3-webhook-fence/proposal.md'] },
            ],
          }),
          deliveryId,
          'webhook-secret',
        );

      const featurePush = pushPayload('refs/heads/spec-draft', 'delivery-branch-1');
      const ignored = await app.inject({
        method: 'POST',
        url: '/api/v1/webhooks/github',
        headers: featurePush.headers,
        payload: featurePush.payload,
      });
      expect(ignored.statusCode).toBe(200);
      expect(ignored.json()).toMatchObject({
        synced: false,
        reason: 'non_default_branch',
      });
      const afterIgnore = await app.inject({
        method: 'GET',
        url: `/api/v1/projects/${project.id}/specs`,
      });
      expect(afterIgnore.json().specs).toEqual([]);

      const defaultPush = pushPayload('refs/heads/main', 'delivery-branch-2');
      const synced = await app.inject({
        method: 'POST',
        url: '/api/v1/webhooks/github',
        headers: defaultPush.headers,
        payload: defaultPush.payload,
      });
      expect(synced.statusCode).toBe(200);
      expect(synced.json().synced).toBe(true);
      expect(synced.json().summary.created).toHaveLength(1);
    } finally {
      await app.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('prefers external_id for review_merged and falls back to headSha only without reviewId', async () => {
    const orgId = '30000000-0000-0000-0000-000000000001';
    const projectId = '40000000-0000-0000-0000-000000000002';
    const runs: ReviewMergedRunCandidate[] = [
      {
        id: 'run-by-external-id',
        orgId,
        projectId,
        headSha: 'a'.repeat(40),
        generation: 1,
      },
      {
        id: 'run-by-head-sha',
        orgId,
        projectId,
        headSha: 'b'.repeat(40),
        generation: 1,
      },
    ];
    const getPullRequest = async (runId: string) =>
      runId === 'run-by-external-id'
        ? { orgId, projectId, externalId: 'review-42' }
        : { orgId, projectId, externalId: 'review-84' };

    await expect(
      findReviewMergedMatch({
        orgId,
        projectId,
        reviewId: 'review-42',
        headSha: 'b'.repeat(40),
        runs,
        getPullRequest,
      }),
    ).resolves.toEqual({ runId: 'run-by-external-id', generation: 1 });

    await expect(
      findReviewMergedMatch({
        orgId,
        projectId,
        reviewId: 'missing-review',
        headSha: 'a'.repeat(40),
        runs,
        getPullRequest,
      }),
    ).resolves.toBeNull();

    await expect(
      findReviewMergedMatch({
        orgId,
        projectId,
        headSha: 'b'.repeat(40),
        runs,
        getPullRequest,
      }),
    ).resolves.toEqual({ runId: 'run-by-head-sha', generation: 1 });
  });
});
