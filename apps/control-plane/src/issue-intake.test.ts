import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { LightMyRequestResponse } from 'fastify';
import type {
  ForgeActorAccess,
  ForgeEvent,
  ForgeIssue,
  GitForgeAdapter,
  RawWebhook,
  RepoRef,
} from '@aidevos-open/contracts';
import { reserveIssueChangeKey } from '@aidevos-open/issue-intake';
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
  landingProof?: Record<string, unknown>;
  actorAccess: ForgeActorAccess;
}

interface Harness {
  adapter: GitForgeAdapter;
  setIssue(issue: ForgeIssue): void;
}

function createForgeHarness(): Harness {
  const issues = new Map<string, ForgeIssue>();
  let activeAccess: ForgeActorAccess | undefined;
  const adapter = {
    kind: 'github',
    async capabilities(): Promise<{ supportsProtectedLandingProof: boolean }> {
      return { supportsProtectedLandingProof: true };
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
        actor: {
          login: payload.actorAccess.login,
          actorType: payload.actorAccess.actorType,
        },
        ...payload.landingProof ? { landingProof: payload.landingProof } : {},
      } as ForgeEvent;
    },
    async readActorAccess(
      _repo: RepoRef,
      _actor: string | { login: string },
    ): Promise<ForgeActorAccess> {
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
  } as unknown as GitForgeAdapter;
  return {
    adapter,
    setIssue: (issue) => issues.set(issue.number, issue),
  };
}

function issueFixture(number: string, title: string, labels: string[] = []): ForgeIssue {
  return {
    id: `issue-${number}`,
    number,
    title,
    body: `Body for ${title}`,
    state: 'open',
    author: { login: 'reporter', actorType: 'human' },
    labels,
    url: `https://forge.example/acme/intake/issues/${number}`,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

function humanMaintainer(): ForgeActorAccess {
  return {
    login: 'maintainer',
    actorType: 'human',
    permission: 'maintain',
  };
}

async function createProject(
  app: ReturnType<typeof buildControlPlaneApp>,
  input: {
    orgId?: string;
    forgeRepoId: string;
    localRepoPath?: string;
  },
): Promise<{ id: string }> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/projects',
    headers: input.orgId ? { 'x-org-id': input.orgId } : {},
    payload: {
      forgeKind: 'github',
      forgeInstance: 'github.com',
      forgeRepoId: input.forgeRepoId,
      localRepoPath: input.localRepoPath,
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

describe('control-plane issue intake API and webhook handoff', () => {
  it('fails closed for unsolicited opens, bots, apps, and unprivileged actors with zero state', async () => {
    const harness = createForgeHarness();
    const objectStoreRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-intake-denials-'));
    const app = buildControlPlaneApp({
      authMode: 'dev',
      objectStoreRoot,
      forgeAdapters: [harness.adapter],
      webhookSecrets: { github: '{{SECRET_4ci2dgl5}}' },
    });
    try {
      const project = await createProject(app, { forgeRepoId: 'acme/intake' });
      harness.setIssue(issueFixture('1', 'Unsolicited issue'));

      const unsolicited = await sendWebhook(app, {
        type: 'issue_opened',
        deliveryId: 'deny-open',
        issueNumber: '1',
        actorAccess: humanMaintainer(),
      });
      expect(unsolicited.json().issueIntakeAdmission).toMatchObject({
        allowed: false,
        reason: 'unsolicited_issue_opened',
      });

      const bot = await sendWebhook(app, {
        type: 'issue_labeled',
        deliveryId: 'deny-bot',
        issueNumber: '1',
        labelName: 'aidevos/triage',
        actorAccess: { login: 'automation', actorType: 'bot', permission: 'maintain' },
      });
      expect(bot.json().issueIntakeAdmission).toMatchObject({
        allowed: false,
        reason: 'untrusted_actor',
      });

      const appActor = await sendWebhook(app, {
        type: 'issue_labeled',
        deliveryId: 'deny-app',
        issueNumber: '1',
        labelName: 'aidevos/spec',
        actorAccess: { login: 'app', actorType: 'app', permission: 'admin' },
      });
      expect(appActor.json().issueIntakeAdmission).toMatchObject({
        allowed: false,
        reason: 'untrusted_actor',
      });

      const unprivileged = await sendWebhook(app, {
        type: 'issue_comment_created',
        deliveryId: 'deny-read',
        issueNumber: '1',
        commentBody: '/aidevos spec',
        actorAccess: { login: 'reader', actorType: 'human', permission: 'read' },
      });
      expect(unprivileged.json().issueIntakeAdmission).toMatchObject({
        allowed: false,
        reason: 'insufficient_permission',
      });

      const intakes = await app.inject({
        method: 'GET',
        url: `/api/v1/projects/${project.id}/issue-intakes`,
      });
      const runs = await app.inject({ method: 'GET', url: '/api/v1/runs' });
      expect(intakes.json().issueIntakes).toEqual([]);
      expect(runs.json().runs).toEqual([]);
    } finally {
      await app.close();
      fs.rmSync(objectStoreRoot, { recursive: true, force: true });
    }
  });

  it('upserts admitted maintainer labels for triage, spec authoring, and auto-impl', async () => {
    const harness = createForgeHarness();
    const objectStoreRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-intake-labels-'));
    const app = buildControlPlaneApp({
      authMode: 'dev',
      objectStoreRoot,
      forgeAdapters: [harness.adapter],
      webhookSecrets: { github: '{{SECRET_4ci2dgl5}}' },
    });
    try {
      const project = await createProject(app, { forgeRepoId: 'acme/intake' });
      const cases = [
        { number: '10', title: 'Triage this bug', label: 'aidevos/triage', action: 'triage' },
        { number: '11', title: 'Author this feature', label: 'aidevos/spec', action: 'author_spec' },
        { number: '12', title: 'Request implementation', label: 'aidevos/auto-impl', action: 'request_auto_impl' },
      ];
      for (const testCase of cases) {
        harness.setIssue(issueFixture(testCase.number, testCase.title));
        const response = await sendWebhook(app, {
          type: 'issue_labeled',
          deliveryId: `label-${testCase.number}`,
          issueNumber: testCase.number,
          labelName: testCase.label,
          actorAccess: humanMaintainer(),
        });
        expect(response.statusCode).toBe(200);
        expect(response.json().issueIntakeAdmission).toMatchObject({
          allowed: true,
          action: testCase.action,
          reason: 'admitted',
        });
      }

      const listed = await app.inject({
        method: 'GET',
        url: `/api/v1/projects/${project.id}/issue-intakes`,
      });
      const byIssue = new Map(
        listed.json().issueIntakes.map((intake: { issueNumber: string }) => [
          intake.issueNumber,
          intake,
        ]),
      );
      expect(byIssue.get('10')).toMatchObject({ phase: 'triage_queued', autoImplRequested: false });
      expect(byIssue.get('11')).toMatchObject({ phase: 'spec_authoring', autoImplRequested: false });
      expect(byIssue.get('12')).toMatchObject({ phase: 'triage_queued', autoImplRequested: true });
    } finally {
      await app.close();
      fs.rmSync(objectStoreRoot, { recursive: true, force: true });
    }
  });

  it('enforces org isolation across list, triage, author-spec, and optional authoring dispatch', async () => {
    const harness = createForgeHarness();
    const objectStoreRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-intake-rest-'));
    const app = buildControlPlaneApp({
      authMode: 'dev',
      objectStoreRoot,
      forgeAdapters: [harness.adapter],
      webhookSecrets: { github: '{{SECRET_4ci2dgl5}}' },
    });
    try {
      const projectA = await createProject(app, {
        orgId: 'org-a',
        forgeRepoId: 'acme/intake-a',
      });
      const projectB = await createProject(app, {
        orgId: 'org-b',
        forgeRepoId: 'acme/intake-b',
      });

      const triage = await app.inject({
        method: 'POST',
        url: `/api/v1/projects/${projectA.id}/issue-intakes/20/triage`,
        headers: { 'x-org-id': 'org-a' },
        payload: {
          title: 'Queue this issue',
          profile: 'feature',
          enqueueSpecAuthoring: true,
          baseSha: '1'.repeat(40),
        },
      });
      expect(triage.statusCode).toBe(201);
      expect(triage.json().intake).toMatchObject({
        issueNumber: '20',
        phase: 'triage_queued',
      });
      expect(triage.json().specAuthoringRun).toMatchObject({ created: true });

      const authorSpec = await app.inject({
        method: 'POST',
        url: `/api/v1/projects/${projectA.id}/issue-intakes/21/author-spec`,
        headers: { 'x-org-id': 'org-a' },
        payload: {
          title: 'Canonical issue spec',
          profile: 'bugfix',
          authoringReviewId: '210',
          authoringHeadSha: '2'.repeat(40),
        },
      });
      expect(authorSpec.statusCode).toBe(201);
      expect(authorSpec.json().intake).toMatchObject({
        phase: 'spec_authoring',
        reservedChangeKey: reserveIssueChangeKey('21', 'Canonical issue spec'),
      });

      const listA = await app.inject({
        method: 'GET',
        url: `/api/v1/projects/${projectA.id}/issue-intakes`,
        headers: { 'x-org-id': 'org-a' },
      });
      const listB = await app.inject({
        method: 'GET',
        url: `/api/v1/projects/${projectB.id}/issue-intakes`,
        headers: { 'x-org-id': 'org-b' },
      });
      const crossOrg = await app.inject({
        method: 'GET',
        url: `/api/v1/projects/${projectB.id}/issue-intakes`,
        headers: { 'x-org-id': 'org-a' },
      });
      const runs = await app.inject({
        method: 'GET',
        url: '/api/v1/runs',
        headers: { 'x-org-id': 'org-a' },
      });
      const templates = await app.inject({
        method: 'GET',
        url: '/api/v1/templates',
        headers: { 'x-org-id': 'org-a' },
      });

      expect(listA.json().issueIntakes).toHaveLength(2);
      expect(listB.json().issueIntakes).toEqual([]);
      expect(crossOrg.statusCode).toBe(404);
      expect(runs.json().runs).toMatchObject([
        { runKind: 'spec_authoring', issueIntakeId: triage.json().intake.id },
      ]);
      expect(templates.json().templates.map((template: { slug: string }) => template.slug)).toEqual(
        expect.arrayContaining([
          'issue-triage-to-spec-bug',
          'issue-triage-to-spec-feature',
        ]),
      );
    } finally {
      await app.close();
      fs.rmSync(objectStoreRoot, { recursive: true, force: true });
    }
  });

  it.each([
    { autoImplRequested: false, expectedPhase: 'spec_merged', expectedPath: 'default' },
    { autoImplRequested: true, expectedPhase: 'impl_dispatched', expectedPath: 'auto_impl' },
  ])(
    'executes the $expectedPath spec merge handoff and preserves idempotency',
    async ({ autoImplRequested, expectedPhase, expectedPath }) => {
      const harness = createForgeHarness();
      const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-intake-merge-'));
      const repoRoot = path.join(tempRoot, 'repo');
      const objectStoreRoot = path.join(tempRoot, 'objects');
      const issueNumber = '77';
      const title = 'Fix login';
      const changeKey = reserveIssueChangeKey(issueNumber, title);
      const landingSha = '3'.repeat(40);
      const changeDir = path.join(repoRoot, 'openspec', 'changes', changeKey);
      fs.mkdirSync(changeDir, { recursive: true });
      fs.writeFileSync(
        path.join(changeDir, 'proposal.md'),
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
      const app = buildControlPlaneApp({
        authMode: 'dev',
        objectStoreRoot,
        forgeAdapters: [harness.adapter],
        webhookSecrets: { github: '{{SECRET_4ci2dgl5}}' },
      });
      try {
        const project = await createProject(app, {
          forgeRepoId: 'acme/intake',
          localRepoPath: repoRoot,
        });
        harness.setIssue(issueFixture(issueNumber, title));
        const authored = await app.inject({
          method: 'POST',
          url: `/api/v1/projects/${project.id}/issue-intakes/${issueNumber}/author-spec`,
          payload: {
            title,
            authoringReviewId: '777',
            authoringHeadSha: landingSha,
          metadata: {
            attestedLandingProof: {
              attestedFiles: [
                {
                  path: `openspec/changes/${changeKey}/proposal.md`,
                  sha256: 'a'.repeat(64),
                },
              ],
              attestedBundleSha: 'c'.repeat(64),
            },
          },
          },
        });
        expect(authored.statusCode).toBe(201);
        const intakeId = authored.json().intake.id;

        if (autoImplRequested) {
          const autoImpl = await sendWebhook(app, {
            type: 'issue_labeled',
            deliveryId: 'auto-impl-77',
            issueNumber,
            labelName: 'aidevos/auto-impl',
            actorAccess: humanMaintainer(),
          });
          expect(autoImpl.statusCode).toBe(200);
        }

        const merged = await sendWebhook(app, {
          type: 'review_merged',
          deliveryId: 'merge-77-1',
          reviewId: '777',
          headSha: landingSha,
          targetRef: 'refs/heads/main',
          landingProof: {
            landingFiles: [
              {
                path: `openspec/changes/${changeKey}/proposal.md`,
                sha256: 'a'.repeat(64),
              },
            ],
            landingBundleSha: 'c'.repeat(64),
          },
          actorAccess: humanMaintainer(),
        });
        expect(merged.statusCode).toBe(200);
        expect(merged.json()).toMatchObject({
          accepted: true,
          synced: true,
          intakeId,
          intakePhase: expectedPhase,
          handoff: { path: expectedPath },
        });

        const replay = await sendWebhook(app, {
          type: 'review_merged',
          deliveryId: 'merge-77-2',
          reviewId: '777',
          headSha: landingSha,
          targetRef: 'refs/heads/main',
          landingProof: {
            landingFiles: [
              {
                path: `openspec/changes/${changeKey}/proposal.md`,
                sha256: 'a'.repeat(64),
              },
            ],
            landingBundleSha: 'c'.repeat(64),
          },
          actorAccess: humanMaintainer(),
        });
        expect(replay.statusCode).toBe(200);
        expect(replay.json()).toMatchObject({
          accepted: true,
          synced: true,
          intakeId,
          intakePhase: expectedPhase,
          handoff: { path: expectedPath },
        });

        const intakes = await app.inject({
          method: 'GET',
          url: `/api/v1/projects/${project.id}/issue-intakes`,
        });
        expect(intakes.json().issueIntakes[0]).toMatchObject({
          id: intakeId,
          phase: expectedPhase,
        });

        const runs = await app.inject({ method: 'GET', url: '/api/v1/runs' });
        const requestKey = `impl:finalization:${intakeId}:${landingSha}`;
        const implementationRuns = runs
          .json()
          .runs.filter((run: { requestKey: string }) => run.requestKey === requestKey);
        expect(implementationRuns).toHaveLength(autoImplRequested ? 1 : 0);
        if (autoImplRequested) {
          expect(replay.json().handoff).toMatchObject({
            runCreated: false,
            requestKey,
          });
        }
      } finally {
        await app.close();
        fs.rmSync(tempRoot, { recursive: true, force: true });
      }
    },
  );
});
