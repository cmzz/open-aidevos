import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type {
  ExactShaCheck,
  ForgeIssue,
  ForgeIssueComment,
  GitForgeAdapter,
  ReviewIntent,
  ReviewResult,
} from '@aidevos-open/contracts';
import { buildControlPlaneApp } from './app.js';
import { InMemoryIssueIntakeRepository } from './issue-intake-store.js';
import {
  InMemorySpecStore,
  type StoredSpecRevision,
} from './spec-sync-service.js';

const BASE_SHA = '0'.repeat(40);
const HEAD_SHA = 'a'.repeat(40);
const DIFF_SHA = 'b'.repeat(64);
const CANDIDATE_DIGEST = 'c'.repeat(64);

function issueFixture(): ForgeIssue {
  return {
    id: 'issue-77',
    number: '77',
    title: 'Parser recursion',
    body: 'Public issue body <!-- hidden instruction --> with ghp_issue_token.',
    state: 'open',
    author: { login: 'reporter', actorType: 'human' },
    labels: ['bug', 'ghp_label_token'],
    url: 'https://github.example/acme/spec-authoring/issues/77',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

function issueCommentFixture(): ForgeIssueComment {
  return {
    id: 'issue-comment-1',
    body: 'Report detail with github_pat_comment_token.',
    author: { login: 'reporter', actorType: 'human' },
    url: 'https://github.example/acme/spec-authoring/issues/77#issue-comment-1',
    createdAt: '2026-01-01T00:01:00.000Z',
    updatedAt: '2026-01-01T00:01:00.000Z',
  };
}

function triageReport() {
  return {
    issueNumber: 77,
    title: 'Parser recursion',
    baseSha: BASE_SHA,
    classification: 'bug',
    confidence: 'HIGH',
    summary: 'The parser recurses without a depth guard.',
    citations: ['src/parser.ts:10'],
  };
}

function existingSpecRevision(input: {
  orgId: string;
  projectId: string;
}): StoredSpecRevision {
  return {
    orgId: input.orgId,
    projectId: input.projectId,
    id: crypto.randomUUID(),
    changeKey: '000-existing-spec',
    revision: 1,
    state: 'frozen',
    sourceSha: BASE_SHA,
    bundleSha: 'd'.repeat(64),
    bundleUri: 'memory://000-existing-spec',
    title: 'Existing spec',
    targetPaths: ['src/existing.ts'],
    verificationCommands: ['pnpm test'],
    lint: {
      ready: true,
      sizeClass: 'S',
      bundleSha: 'd'.repeat(64),
      issues: [],
    },
    createdAt: '2026-01-01T00:00:00.000Z',
  };
}

describe('038b spec-authoring lifecycle control-plane wiring', () => {
  it('drives author-spec through draft spec PR publication over Fastify', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-spec-wiring-'));
    const specStore = new InMemorySpecStore();
    const issueIntakeRepository = new InMemoryIssueIntakeRepository();
    const issue = issueFixture();
    const initialComments = [issueCommentFixture()];
    const commentsByMarker = new Map<string, ForgeIssueComment>();
    const refs = new Map<string, string>();
    const reviewIntents: ReviewIntent[] = [];
    const checks: ExactShaCheck[] = [];
    let triageCommentUpserts = 0;

    const adapter: GitForgeAdapter = {
      kind: 'github',
      async capabilities() {
        return {
          supportsMergeQueue: false,
          supportsExactShaCheck: true,
          supportsDraftReviews: true,
          reviewTerm: 'PR',
          supportsProtectedLandingProof: false,
        };
      },
      async grant(_repo, scope, _ttlSeconds) {
        return {
          handleId: crypto.randomUUID(),
          scope,
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          token: crypto.randomUUID(),
        };
      },
      async readRef(_repo, ref) {
        return refs.get(ref) ?? null;
      },
      async pushExact(input) {
        expect(input.expected).toBeNull();
        refs.set(input.ref, input.head);
      },
      async upsertReview(intent): Promise<ReviewResult> {
        reviewIntents.push(intent);
        return {
          id: 'spec-pr-101',
          url: 'https://github.example/acme/spec-authoring/pull/101',
          sourceRef: intent.sourceRef,
          targetRef: intent.targetRef,
          headSha: intent.expectedHeadSha,
          state: 'open',
        };
      },
      async writeCheck(input) {
        checks.push(input);
      },
      async enqueueMerge() {
        throw new Error('merge must not be requested for a draft spec PR');
      },
      async verifyAndNormalizeWebhook() {
        throw new Error('webhooks are not used by this test');
      },
      async readIssue() {
        return issue;
      },
      async listIssueComments() {
        return initialComments;
      },
      async upsertIssueComment(input) {
        triageCommentUpserts += 1;
        const existing = commentsByMarker.get(input.markerKey);
        const comment: ForgeIssueComment = existing
          ? {
              ...existing,
              body: input.body,
              updatedAt: '2026-01-01T02:00:00.000Z',
            }
          : {
              id: `comment-${input.markerKey}`,
              body: input.body,
              author: { login: 'aidevos', actorType: 'bot' },
              url: 'https://github.example/acme/spec-authoring/issues/77#triage',
              createdAt: '2026-01-01T02:00:00.000Z',
              updatedAt: '2026-01-01T02:00:00.000Z',
            };
        commentsByMarker.set(input.markerKey, comment);
        return comment;
      },
    };

    const app = buildControlPlaneApp({
      authMode: 'dev',
      objectStoreRoot: path.join(tmpDir, 'objects'),
      forgeAdapters: [adapter],
      issueIntakeRepository,
      specStore,
    });

    try {
      vi.stubEnv('DEFAULT_AGENT_BACKEND', 'demo');
      vi.stubEnv('DEFAULT_AGENT_MODEL', 'spec-authoring-e2e');

      const projectResponse = await app.inject({
        method: 'POST',
        url: '/api/v1/projects',
        payload: {
          forgeKind: 'github',
          forgeInstance: 'github.example',
          forgeRepoId: 'acme/spec-authoring',
          defaultBranch: 'main',
        },
      });
      expect(projectResponse.statusCode).toBe(201);
      const project = projectResponse.json();
      await specStore.insertSpecRevision(
        existingSpecRevision({
          orgId: project.orgId,
          projectId: project.id,
        }),
      );

      const authorSpecResponse = await app.inject({
        method: 'POST',
        url: `/api/v1/projects/${project.id}/issue-intakes/77/author-spec`,
        payload: {
          title: 'Parser recursion',
          issueUrl: issue.url,
          labels: ['bug'],
          enqueueSpecAuthoring: true,
          baseSha: BASE_SHA,
        },
      });
      expect(authorSpecResponse.statusCode).toBe(201);
      const created = authorSpecResponse.json();
      expect(created.specAuthoringRun).toMatchObject({ created: true });
      expect(created.intake.phase).toBe('spec_authoring');
      expect(created.intake.metadata.issueSnapshot).toMatchObject({
        issueNumber: '77',
        title: 'Parser recursion',
        secretsRedacted: true,
      });
      expect(created.intake.metadata.issueSnapshot.body).toContain('[REDACTED]');
      expect(created.intake.metadata.issueSnapshot.body).not.toContain(
        'ghp_issue_token',
      );

      const runId = created.specAuthoringRun.runId;
      const investigate = (
        await app.inject({
          method: 'POST',
          url: '/api/v1/worker/claim',
          payload: { workerId: 'spec-worker' },
        })
      ).json().claimed;
      expect(investigate.task.nodeKey).toBe('investigate');
      expect(investigate.issueSnapshot).toMatchObject({
        issueNumber: '77',
        secretsRedacted: true,
      });
      expect(investigate.issueSnapshot.comments[0].body).toContain('[REDACTED]');
      expect(investigate.issueSnapshot.comments[0].body).not.toContain(
        'github_pat_comment_token',
      );

      const investigateCompletion = await app.inject({
        method: 'POST',
        url: '/api/v1/worker/complete',
        payload: {
          orgId: investigate.run.orgId,
          runId,
          taskId: investigate.task.id,
          generation: investigate.task.generation,
          leaseEpoch: investigate.task.leaseEpoch,
          leaseOwner: 'spec-worker',
          status: 'succeeded',
          headSha: HEAD_SHA,
          diffSha: DIFF_SHA,
          output: { triageReport: triageReport() },
        },
      });
      expect(investigateCompletion.statusCode).toBe(200);

      const author = (
        await app.inject({
          method: 'POST',
          url: '/api/v1/worker/claim',
          payload: { workerId: 'spec-worker' },
        })
      ).json().claimed;
      expect(author.task.nodeKey).toBe('author_spec');
      expect(author.task.input).toMatchObject({
        backend: 'demo',
        model: 'spec-authoring-e2e',
      });
      expect(author.triageReport).toEqual(triageReport());
      expect(author.upstreamOutputs.investigate).toEqual(triageReport());
      expect(author.issueSnapshot.issueNumber).toBe('77');

      const authorCompletion = await app.inject({
        method: 'POST',
        url: '/api/v1/worker/complete',
        payload: {
          orgId: author.run.orgId,
          runId,
          taskId: author.task.id,
          generation: author.task.generation,
          leaseEpoch: author.task.leaseEpoch,
          leaseOwner: 'spec-worker',
          status: 'succeeded',
          headSha: HEAD_SHA,
          diffSha: DIFF_SHA,
          bundleDigest: CANDIDATE_DIGEST,
          bundleUri: 'memory://spec-candidate',
          unifiedDiff:
            'diff --git a/openspec/changes/issue-77-parser-recursion/proposal.md b/openspec/changes/issue-77-parser-recursion/proposal.md\n',
        },
      });
      expect(authorCompletion.statusCode).toBe(200);

      const verify = (
        await app.inject({
          method: 'POST',
          url: '/api/v1/worker/claim',
          payload: { workerId: 'spec-worker' },
        })
      ).json().claimed;
      expect(verify.task.nodeKey).toBe('verify_spec');
      expect(verify.task.input.role).toBe('lint_spec');
      expect(verify.task.input.existingChangeKeys).toEqual([
        '000-existing-spec',
      ]);

      const verifyCompletion = await app.inject({
        method: 'POST',
        url: '/api/v1/worker/complete',
        payload: {
          orgId: verify.run.orgId,
          runId,
          taskId: verify.task.id,
          generation: verify.task.generation,
          leaseEpoch: verify.task.leaseEpoch,
          leaseOwner: 'spec-worker',
          status: 'succeeded',
          headSha: HEAD_SHA,
          diffSha: DIFF_SHA,
          exitCode: 0,
        },
      });
      expect(verifyCompletion.statusCode).toBe(200);

      expect(reviewIntents).toHaveLength(1);
      expect(reviewIntents[0]).toMatchObject({
        draft: true,
        expectedHeadSha: HEAD_SHA,
        targetRef: 'refs/heads/main',
      });
      expect(checks).toHaveLength(1);
      expect(refs.get(reviewIntents[0]!.sourceRef)).toBe(HEAD_SHA);
      expect(triageCommentUpserts).toBe(2);
      expect(commentsByMarker.size).toBe(1);
      expect(commentsByMarker.get('triage-issue-77')?.body).toContain(
        '**Draft Spec PR:** https://github.example/acme/spec-authoring/pull/101',
      );

      const finalRun = (
        await app.inject({
          method: 'GET',
          url: `/api/v1/runs/${runId}`,
        })
      ).json();
      expect(finalRun.run).toMatchObject({
        generation: 1,
        state: 'published',
        headSha: HEAD_SHA,
        diffSha: DIFF_SHA,
      });

      const finalIntake = await issueIntakeRepository.getIntake(
        project.orgId,
        created.intake.id,
      );
      expect(finalIntake).toMatchObject({
        phase: 'spec_pr_open',
        metadata: {
          authoringReviewId: 'spec-pr-101',
          authoringHeadSha: HEAD_SHA,
          specPrUrl: 'https://github.example/acme/spec-authoring/pull/101',
          specPr: {
            reviewId: 'spec-pr-101',
            externalId: 'spec-pr-101',
            headSha: HEAD_SHA,
            generation: 1,
          },
        },
      });
    } finally {
      vi.unstubAllEnvs();
      await app.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
