import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { LightMyRequestResponse } from 'fastify';
import { describe, expect, it } from 'vitest';
import type {
  ForgeActorAccess,
  ForgeCapabilities,
  ForgeEvent,
  ForgeIssue,
  ForgeReviewDetail,
  ForgeReviewThread,
  GitForgeAdapter,
  RawWebhook,
  RepoRef,
} from '@aidevos-open/contracts';
import { reserveIssueChangeKey } from '@aidevos-open/issue-intake';
import {
  InMemoryIssueIntakeRepository,
  type IssueIntakeRepository,
} from './issue-intake-store.js';
import { buildControlPlaneApp } from './app.js';

interface WebhookPayload {
  type: ForgeEvent['type'];
  deliveryId: string;
  issueNumber?: string;
  reviewId?: string;
  headSha?: string;
  targetRef?: string;
  labelName?: string;
  commentBody?: string;
  reviewState?: string;
  landingProof?: Record<string, unknown>;
  actorAccess: ForgeActorAccess;
}

interface Harness {
  adapter: GitForgeAdapter;
  setIssue(issue: ForgeIssue): void;
  setReview(review: ForgeReviewDetail, threads?: ForgeReviewThread[]): void;
  setSupportsProtectedLandingProof(supported: boolean): void;
  closeReviewCalls(): number;
}

function createForgeHarness(): Harness {
  const issues = new Map<string, ForgeIssue>();
  const reviews = new Map<string, ForgeReviewDetail>();
  const reviewThreads = new Map<string, ForgeReviewThread[]>();
  let activeAccess: ForgeActorAccess | undefined;
  let closeCalls = 0;
  let supportsProtectedLandingProof = true;
  const adapter = {
    kind: 'github',
    async capabilities(): Promise<ForgeCapabilities> {
      return {
        supportsMergeQueue: false,
        supportsExactShaCheck: true,
        supportsDraftReviews: true,
        reviewTerm: 'PR',
        supportsProtectedLandingProof,
      };
    },
    async verifyAndNormalizeWebhook(raw: RawWebhook): Promise<ForgeEvent> {
      const payload = JSON.parse(raw.rawBody) as WebhookPayload;
      activeAccess = payload.actorAccess;
      return {
        deliveryId: payload.deliveryId,
        forgeKind: 'github',
        instance: 'github.com',
        repoId: 'acme/intake',
        type: payload.type,
        reviewId: payload.reviewId,
        headSha: payload.headSha,
        targetRef: payload.targetRef,
        issueNumber: payload.issueNumber,
        labelName: payload.labelName,
        commentBody: payload.commentBody,
        reviewState: payload.reviewState,
        actor: {
          login: payload.actorAccess.login,
          actorType: payload.actorAccess.actorType,
        },
        ...(payload.landingProof ? { landingProof: payload.landingProof } : {}),
      } as ForgeEvent;
    },
    async readActorAccess(): Promise<ForgeActorAccess> {
      if (!activeAccess) throw new Error('missing active actor access');
      return activeAccess;
    },
    async readRef(): Promise<null> {
      return null;
    },
    async readIssue(_repo: RepoRef, issueNumber: string): Promise<ForgeIssue> {
      const issue = issues.get(issueNumber);
      if (!issue) throw new Error(`issue not found: ${issueNumber}`);
      return issue;
    },
    async listIssueComments(): Promise<[]> {
      return [];
    },
    async readReview(_repo: RepoRef, reviewId: string): Promise<ForgeReviewDetail> {
      const review = reviews.get(reviewId);
      if (!review) throw new Error(`review not found: ${reviewId}`);
      return review;
    },
    async listReviewThreads(_repo: RepoRef, reviewId: string): Promise<ForgeReviewThread[]> {
      return reviewThreads.get(reviewId) ?? [];
    },
    async closeReview(input: {
      repo: RepoRef;
      reviewId: string;
      expectedHeadSha: string;
    }): Promise<void> {
      closeCalls += 1;
      const review = reviews.get(input.reviewId);
      if (!review) throw new Error(`review not found: ${input.reviewId}`);
      if (review.state === 'merged') throw new Error('review already merged');
      if (review.headSha !== input.expectedHeadSha) throw new Error('review head mismatch');
      reviews.set(input.reviewId, { ...review, state: 'closed' });
    },
  } as unknown as GitForgeAdapter;
  return {
    adapter,
    setIssue: (issue) => issues.set(issue.number, issue),
    setReview: (review, threads = []) => {
      reviews.set(review.id, review);
      reviewThreads.set(review.id, threads);
    },
    setSupportsProtectedLandingProof: (supported) => {
      supportsProtectedLandingProof = supported;
    },
    closeReviewCalls: () => closeCalls,
  };
}

function issueFixture(number: string, title: string): ForgeIssue {
  return {
    id: `issue-${number}`,
    number,
    title,
    body: `Body for ${title}`,
    state: 'open',
    author: { login: 'reporter', actorType: 'human' },
    labels: [],
    url: `https://forge.example/acme/intake/issues/${number}`,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

function maintainer(): ForgeActorAccess {
  return {
    login: 'maintainer',
    actorType: 'human',
    permission: 'maintain',
  };
}

function reporter(): ForgeActorAccess {
  return {
    login: 'reporter',
    actorType: 'human',
    permission: 'read',
  };
}

async function createProject(
  app: ReturnType<typeof buildControlPlaneApp>,
  forgeRepoId: string,
  localRepoPath?: string,
): Promise<{ id: string }> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/projects',
    payload: {
      forgeKind: 'github',
      forgeInstance: 'github.com',
      forgeRepoId,
      localRepoPath,
    },
  });
  expect(response.statusCode).toBe(201);
  return response.json();
}

async function sendWebhook(
  app: ReturnType<typeof buildControlPlaneApp>,
  payload: WebhookPayload,
): Promise<LightMyRequestResponse> {
  return app.inject({
    method: 'POST',
    url: '/api/v1/webhooks/github',
    headers: { 'content-type': 'application/json' },
    payload: JSON.stringify(payload),
  });
}

function createHarnessApp(input: {
  harness: Harness;
  issueIntakeRepository: IssueIntakeRepository;
  objectStoreRoot: string;
}): ReturnType<typeof buildControlPlaneApp> {
  return buildControlPlaneApp({
    authMode: 'dev',
    objectStoreRoot: input.objectStoreRoot,
    forgeAdapters: [input.harness.adapter],
    issueIntakeRepository: input.issueIntakeRepository,
    webhookSecrets: { github: '{{SECRET_4ci2dgl5}}' },
  });
}

function seedIntake(
  repository: IssueIntakeRepository,
  projectId: string,
  input: {
    issueNumber: string;
    phase: 'awaiting_clarification' | 'spec_pr_open' | 'spec_authoring';
    clarificationsLeft?: number;
    metadata?: Record<string, unknown>;
  },
): Promise<void> {
  return repository
    .upsertIntake({
      orgId: '00000000-0000-0000-0000-000000000001',
      id: crypto.randomUUID(),
      projectId,
      sourceKind: 'forge_issue',
      externalIssueId: input.issueNumber,
      issueNumber: input.issueNumber,
      issueUrl: `https://forge.example/acme/intake/issues/${input.issueNumber}`,
      title: `Issue ${input.issueNumber}`,
      reservedChangeKey: `031b-${input.issueNumber}`,
      phase: input.phase,
      clarificationsLeft: input.clarificationsLeft ?? 2,
      metadata: input.metadata ?? {},
    })
    .then(() => undefined);
}

function proofFixture(changeKey: string): {
  files: Array<{ path: string; sha256: string }>;
  bundleSha: string;
} {
  return {
    files: [
      {
        path: `openspec/changes/${changeKey}/proposal.md`,
        sha256: 'a'.repeat(64),
      },
    ],
    bundleSha: 'c'.repeat(64),
  };
}

function writeProposal(repoRoot: string, proposalPath: string): void {
  fs.mkdirSync(path.dirname(path.join(repoRoot, proposalPath)), { recursive: true });
  fs.writeFileSync(
    path.join(repoRoot, proposalPath),
    [
      '# Proposal: Fix Login',
      '',
      '## Target Paths',
      '- `src/login.ts`',
      '',
      '## Acceptance Criteria',
      '- Login failures are corrected',
      '',
      '## Verification Commands',
      '- `pnpm test`',
      '',
    ].join('\n'),
  );
}

describe('control-plane clarification, supersession, and landing proof', () => {
  it('denies external clarification replies and resumes only with maintainer confirmation', async () => {
    const harness = createForgeHarness();
    const repository = new InMemoryIssueIntakeRepository();
    const objectStoreRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-refinement-clarify-'));
    const app = createHarnessApp({ harness, issueIntakeRepository: repository, objectStoreRoot });
    try {
      const project = await createProject(app, 'acme/intake');
      harness.setIssue(issueFixture('1', 'Clarify this issue'));
      await seedIntake(repository, project.id, {
        issueNumber: '1',
        phase: 'awaiting_clarification',
        clarificationsLeft: 1,
      });

      const external = await sendWebhook(app, {
        type: 'issue_comment_created',
        deliveryId: 'clarify-external',
        issueNumber: '1',
        commentBody: '/aidevos clarify-ok',
        actorAccess: reporter(),
      });
      expect(external.statusCode).toBe(200);
      expect(external.json()).toMatchObject({
        accepted: false,
        runsCreated: 0,
        clarificationResume: {
          allowed: false,
          reason: 'maintainer_confirmation_required',
        },
      });
      expect((await app.inject({ method: 'GET', url: '/api/v1/runs' })).json().runs).toEqual([]);

      const admitted = await sendWebhook(app, {
        type: 'issue_comment_created',
        deliveryId: 'clarify-maintainer',
        issueNumber: '1',
        commentBody: '/aidevos clarify-ok',
        actorAccess: maintainer(),
      });
      expect(admitted.statusCode).toBe(200);
      expect(admitted.json()).toMatchObject({
        accepted: true,
        intakePhase: 'spec_authoring',
        clarificationResume: {
          allowed: true,
          clarificationsLeft: 0,
        },
        runsCreated: 0,
      });
      const intakes = await app.inject({
        method: 'GET',
        url: `/api/v1/projects/${project.id}/issue-intakes`,
      });
      expect(intakes.json().issueIntakes[0]).toMatchObject({
        phase: 'spec_authoring',
        clarificationsLeft: 0,
      });
    } finally {
      await app.close();
      fs.rmSync(objectStoreRoot, { recursive: true, force: true });
    }
  });

  it('fails closed when clarification turns are exhausted', async () => {
    const harness = createForgeHarness();
    const repository = new InMemoryIssueIntakeRepository();
    const objectStoreRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-refinement-cap-'));
    const app = createHarnessApp({ harness, issueIntakeRepository: repository, objectStoreRoot });
    try {
      const project = await createProject(app, 'acme/intake');
      harness.setIssue(issueFixture('2', 'Exhausted clarification'));
      await seedIntake(repository, project.id, {
        issueNumber: '2',
        phase: 'awaiting_clarification',
        clarificationsLeft: 0,
      });
      const response = await sendWebhook(app, {
        type: 'issue_comment_created',
        deliveryId: 'clarify-exhausted',
        issueNumber: '2',
        commentBody: '/aidevos clarify-ok',
        actorAccess: maintainer(),
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        accepted: false,
        runsCreated: 0,
        clarificationResume: {
          allowed: false,
          reason: 'clarification_cap_exhausted',
        },
      });
      expect((await app.inject({ method: 'GET', url: '/api/v1/runs' })).json().runs).toEqual([]);
    } finally {
      await app.close();
      fs.rmSync(objectStoreRoot, { recursive: true, force: true });
    }
  });

  it('supersedes an open g1 review and records the next generation', async () => {
    const harness = createForgeHarness();
    const repository = new InMemoryIssueIntakeRepository();
    const objectStoreRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-refinement-supersede-'));
    const app = createHarnessApp({ harness, issueIntakeRepository: repository, objectStoreRoot });
    try {
      const project = await createProject(app, 'acme/intake');
      await seedIntake(repository, project.id, {
        issueNumber: '3',
        phase: 'spec_pr_open',
        metadata: {
          authoringReviewId: '210',
          generation: 1,
          reworkLeft: 2,
        },
      });
      harness.setReview(
        {
          id: '210',
          title: 'Spec PR',
          body: 'spec',
          state: 'open',
          draft: true,
          author: { login: 'agent', actorType: 'bot' },
          headSha: '1'.repeat(40),
          sourceRef: 'refs/heads/ai-delivery/org/run/g1',
          targetRef: 'refs/heads/main',
          url: 'https://forge.example/acme/intake/pull/210',
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
        [
          {
            id: 'thread-1',
            body: 'Please tighten the landing proof.',
            author: maintainer(),
            path: 'openspec/changes/031b-3/proposal.md',
            resolved: false,
          },
        ],
      );

      const response = await sendWebhook(app, {
        type: 'review_comment_created',
        deliveryId: 'supersede-g1',
        reviewId: '210',
        commentBody: '/aidevos revise',
        actorAccess: maintainer(),
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        accepted: true,
        intakePhase: 'superseding',
        priorPullRequestState: 'stale',
        reviewClosed: true,
        supersession: {
          generation: 1,
          nextGeneration: 2,
          reworkLeft: 1,
        },
      });
      expect(harness.closeReviewCalls()).toBe(1);
      const intakes = await app.inject({
        method: 'GET',
        url: `/api/v1/projects/${project.id}/issue-intakes`,
      });
      expect(intakes.json().issueIntakes[0].metadata).toMatchObject({
        reworkLeft: 1,
        nextGeneration: 2,
        priorPullRequestState: 'stale',
      });
    } finally {
      await app.close();
      fs.rmSync(objectStoreRoot, { recursive: true, force: true });
    }
  });

  it('fails closed when g1 merges during supersession', async () => {
    const harness = createForgeHarness();
    const repository = new InMemoryIssueIntakeRepository();
    const objectStoreRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-refinement-race-'));
    const app = createHarnessApp({ harness, issueIntakeRepository: repository, objectStoreRoot });
    try {
      const project = await createProject(app, 'acme/intake');
      await seedIntake(repository, project.id, {
        issueNumber: '4',
        phase: 'spec_pr_open',
        metadata: {
          authoringReviewId: '211',
          generation: 1,
          reworkLeft: 1,
        },
      });
      harness.setReview({
        id: '211',
        title: 'Spec PR',
        body: 'spec',
        state: 'merged',
        draft: false,
        author: { login: 'agent', actorType: 'bot' },
        headSha: '1'.repeat(40),
        sourceRef: 'refs/heads/ai-delivery/org/run/g1',
        targetRef: 'refs/heads/main',
        url: 'https://forge.example/acme/intake/pull/211',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      });
      const response = await sendWebhook(app, {
        type: 'review_submitted',
        deliveryId: 'supersede-race',
        reviewId: '211',
        reviewState: 'changes_requested',
        actorAccess: maintainer(),
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        accepted: false,
        runsCreated: 0,
        reason: 'close_merge_race_detected',
        error: 'close_merge_race_detected',
      });
      expect(harness.closeReviewCalls()).toBe(0);
    } finally {
      await app.close();
      fs.rmSync(objectStoreRoot, { recursive: true, force: true });
    }
  });

  it.each([
    { autoImplRequested: false, expectedPhase: 'spec_merged', expectedPath: 'default' },
    { autoImplRequested: true, expectedPhase: 'impl_dispatched', expectedPath: 'auto_impl' },
  ])(
    'finalizes a verified landing proof for $expectedPath',
    async ({ autoImplRequested, expectedPhase, expectedPath }) => {
      const harness = createForgeHarness();
      const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-refinement-proof-'));
      const repoRoot = path.join(tempRoot, 'repo');
      const objectStoreRoot = path.join(tempRoot, 'objects');
      const issueNumber = '88';
      const title = 'Fix login';
      const changeKey = reserveIssueChangeKey(issueNumber, title);
      const proposalPath = `openspec/changes/${changeKey}/proposal.md`;
      const proof = proofFixture(changeKey);
      writeProposal(repoRoot, proposalPath);
      const app = createHarnessApp({
        harness,
        issueIntakeRepository: new InMemoryIssueIntakeRepository(),
        objectStoreRoot,
      });
      try {
        const project = await createProject(app, 'acme/intake', repoRoot);
        harness.setIssue(issueFixture(issueNumber, title));
        const authored = await app.inject({
          method: 'POST',
          url: `/api/v1/projects/${project.id}/issue-intakes/${issueNumber}/author-spec`,
          payload: {
            title,
            authoringReviewId: '888',
            authoringHeadSha: '3'.repeat(40),
            metadata: {
              attestedLandingProof: {
                attestedFiles: proof.files,
                attestedBundleSha: proof.bundleSha,
              },
            },
          },
        });
        expect(authored.statusCode).toBe(201);
        const intakeId = authored.json().intake.id;
        if (autoImplRequested) {
          const autoImpl = await sendWebhook(app, {
            type: 'issue_labeled',
            deliveryId: 'proof-auto-impl',
            issueNumber,
            labelName: 'aidevos/auto-impl',
            actorAccess: maintainer(),
          });
          expect(autoImpl.statusCode).toBe(200);
        }

        const merged = await sendWebhook(app, {
          type: 'review_merged',
          deliveryId: 'proof-verified',
          reviewId: '888',
          headSha: '3'.repeat(40),
          targetRef: 'refs/heads/main',
          landingProof: {
            landingFiles: proof.files,
            landingBundleSha: proof.bundleSha,
          },
          actorAccess: maintainer(),
        });
        expect(merged.statusCode).toBe(200);
        expect(merged.json()).toMatchObject({
          accepted: true,
          intakeId,
          intakePhase: expectedPhase,
          landingProof: { verified: true },
          handoff: { path: expectedPath },
        });
        const runs = await app.inject({ method: 'GET', url: '/api/v1/runs' });
        const implementationRuns = runs
          .json()
          .runs.filter((run: { runKind: string }) => run.runKind === 'implementation');
        expect(implementationRuns).toHaveLength(autoImplRequested ? 1 : 0);
      } finally {
        await app.close();
        fs.rmSync(tempRoot, { recursive: true, force: true });
      }
    },
  );

  it.each([
    {
      failure: 'a tampered squash bundle',
      supported: true,
      expectedReason: 'bundle_sha_mismatch',
    },
    {
      failure: 'an unsupported protected landing proof',
      supported: false,
      expectedReason: 'protected_landing_proof_unsupported',
    },
  ])('rejects $failure without dispatching implementation', async ({
    supported,
    expectedReason,
  }) => {
    const harness = createForgeHarness();
    harness.setSupportsProtectedLandingProof(supported);
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-refinement-tampered-'));
    const repoRoot = path.join(tempRoot, 'repo');
    const objectStoreRoot = path.join(tempRoot, 'objects');
    const issueNumber = '89';
    const title = 'Tamper proof';
    const changeKey = reserveIssueChangeKey(issueNumber, title);
    const proposalPath = `openspec/changes/${changeKey}/proposal.md`;
    const proof = proofFixture(changeKey);
      writeProposal(repoRoot, proposalPath);
    const app = createHarnessApp({
      harness,
      issueIntakeRepository: new InMemoryIssueIntakeRepository(),
      objectStoreRoot,
    });
    try {
      const project = await createProject(app, 'acme/intake', repoRoot);
      harness.setIssue(issueFixture(issueNumber, title));
      const authored = await app.inject({
        method: 'POST',
        url: `/api/v1/projects/${project.id}/issue-intakes/${issueNumber}/author-spec`,
        payload: {
          title,
          authoringReviewId: '889',
          authoringHeadSha: '3'.repeat(40),
          metadata: {
            attestedLandingProof: {
              attestedFiles: proof.files,
              attestedBundleSha: proof.bundleSha,
            },
          },
        },
      });
      expect(authored.statusCode).toBe(201);
      await sendWebhook(app, {
        type: 'issue_labeled',
        deliveryId: 'tampered-auto-impl',
        issueNumber,
        labelName: 'aidevos/auto-impl',
        actorAccess: maintainer(),
      });
      const merged = await sendWebhook(app, {
        type: 'review_merged',
        deliveryId: 'proof-tampered',
        reviewId: '889',
        headSha: '3'.repeat(40),
        targetRef: 'refs/heads/main',
        landingProof: {
          landingFiles: proof.files,
          landingBundleSha: supported ? 'e'.repeat(64) : proof.bundleSha,
        },
        actorAccess: maintainer(),
      });
      expect(merged.statusCode).toBe(412);
      expect(merged.json()).toMatchObject({
        accepted: false,
        error: 'spec_landing_proof_failed',
        reason: expectedReason,
        landingProof: {
          verified: false,
          reason: expectedReason,
        },
      });
      const runs = await app.inject({ method: 'GET', url: '/api/v1/runs' });
      expect(
        runs
          .json()
          .runs.filter((run: { runKind: string }) => run.runKind === 'implementation'),
      ).toEqual([]);
    } finally {
      await app.close();
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});
