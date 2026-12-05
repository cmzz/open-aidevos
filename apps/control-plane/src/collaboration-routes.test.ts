import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import type { Pool } from 'pg';
import { describe, expect, it } from 'vitest';
import { buildControlPlaneApp } from './app.js';
import {
  createAccountRepository,
  generateSessionToken,
  hashSessionToken,
  serializeSessionCookie,
} from './auth/accounts.js';
import {
  registerCollaborationRoutes,
  type RegisterCollaborationRoutesDeps,
} from './collaboration-routes.js';
import { InMemoryIssueIntakeRepository } from './issue-intake-store.js';
import {
  InMemorySpecStore,
  type StoredSpecRevision,
} from './spec-sync-service.js';

function specRevision(
  projectId: string,
  input: {
    id: string;
    changeKey: string;
    bundleUri: string;
  },
): StoredSpecRevision {
  return {
    orgId: '00000000-0000-0000-0000-000000000001',
    projectId,
    id: input.id,
    changeKey: input.changeKey,
    revision: 1,
    state: 'frozen',
    sourceSha: '1'.repeat(40),
    bundleSha: 'a'.repeat(64),
    bundleUri: input.bundleUri,
    title: 'Collaboration API',
    targetPaths: ['apps/control-plane/src/collaboration-routes.ts'],
    verificationCommands: ['pnpm test'],
    lint: {
      ready: true,
      sizeClass: 'S',
      bundleSha: 'a'.repeat(64),
      issues: [],
    },
    createdAt: new Date().toISOString(),
  };
}

function createOidcReviewerToken(): string {
  const verificationKey = 'collaboration-rbac-test-secret';
  const encode = (value: Record<string, unknown>): string =>
    Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
  const header = encode({ alg: 'HS256', typ: 'JWT' });
  const payload = encode({
    iss: 'https://issuer.example.test',
    aud: 'control-plane',
    sub: 'oidc-reviewer@example.test',
    org_id: '00000000-0000-0000-0000-000000000001',
    roles: ['approver'],
    exp: Math.floor(Date.now() / 1000) + 300,
  });
  const signature = crypto
    .createHmac('sha256', verificationKey)
    .update(`${header}.${payload}`)
    .digest('base64url');
  return `${header}.${payload}.${signature}`;
}

describe('058a Human-AI Collaboration APIs', () => {
  it('allows reviewer-scoped collaboration mutations in local and oidc modes', async () => {
    const accountRepository = createAccountRepository();
    const reviewer = await accountRepository.createMember({
      orgId: '00000000-0000-0000-0000-000000000001',
      email: 'local-reviewer@example.test',
      displayName: 'Local Reviewer',
      role: 'reviewer',
      passwordHash: null,
    });
    const sessionToken = generateSessionToken();
    await accountRepository.createSession({
      userId: reviewer.user.id,
      activeOrgId: reviewer.membership.orgId,
      tokenHash: hashSessionToken(sessionToken),
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
    });
    const localCookie = serializeSessionCookie(sessionToken);
    const oidcToken = createOidcReviewerToken();
    const localObjectStoreRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), 'aidevos-rbac-local-'),
    );
    const oidcObjectStoreRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), 'aidevos-rbac-oidc-'),
    );

    const localApp = buildControlPlaneApp({
      authMode: 'local',
      accountRepository,
      objectStoreRoot: localObjectStoreRoot,
    });
    const oidcApp = buildControlPlaneApp({
      authMode: 'oidc',
      oidcConfig: {
        issuer: 'https://issuer.example.test',
        audience: 'control-plane',
        algorithm: 'HS256',
        verificationKey: 'collaboration-rbac-test-secret',
      },
      objectStoreRoot: oidcObjectStoreRoot,
    });

    const headersByMode = [
      { app: localApp, headers: { cookie: localCookie } },
      { app: oidcApp, headers: { authorization: `Bearer ${oidcToken}` } },
    ];
    const reviewerRequests = [
      {
        method: 'POST' as const,
        url: '/api/v1/runs/missing-run/comments',
        payload: {
          generation: 1,
          filePath: 'src/review.ts',
          lineNumber: 1,
          body: 'Reviewer comment',
        },
      },
      {
        method: 'POST' as const,
        url: '/api/v1/projects/missing-project/issue-intakes/missing-intake/clarify',
        payload: { answers: [], body: 'Clarification' },
      },
      {
        method: 'POST' as const,
        url: '/api/v1/requirements/missing-requirement/snapshots/missing-snapshot/confirm',
        payload: {},
      },
      {
        method: 'POST' as const,
        url: '/api/v1/requirements/missing-requirement/comments',
        payload: { snapshotId: 'missing-snapshot', body: 'Requirement comment' },
      },
      {
        method: 'POST' as const,
        url: '/api/v1/requirements/missing-requirement/defects',
        payload: { title: 'Requirement defect', body: 'Needs review' },
      },
      {
        method: 'POST' as const,
        url: '/api/v1/requirements/missing-requirement/defects/missing-defect/comments',
        payload: { body: 'Defect comment' },
      },
      {
        method: 'POST' as const,
        url: '/api/v1/requirements/missing-requirement/defects/missing-defect/attachments',
        payload: { attachments: [] },
      },
    ];

    try {
      for (const { app, headers } of headersByMode) {
        for (const request of reviewerRequests) {
          const response = await app.inject({ ...request, headers });
          expect(response.statusCode).not.toBe(403);
        }

        const product = await app.inject({
          method: 'POST',
          url: '/api/v1/products',
          headers,
          payload: { slug: 'reviewer-blocked-product', name: 'Reviewer Blocked Product' },
        });
        expect(product.statusCode).toBe(403);

        const run = await app.inject({
          method: 'POST',
          url: '/api/v1/runs',
          headers,
          payload: {
            projectId: 'missing-project',
            specId: 'missing-spec',
            templateSlug: 'standard-feature',
          },
        });
        expect(run.statusCode).toBe(403);

        const admin = await app.inject({
          method: 'POST',
          url: '/api/v1/admin/audit',
          headers,
          payload: {},
        });
        expect(admin.statusCode).toBe(403);
        expect(admin.json().error).toBe('admin_role_required');
      }
    } finally {
      await Promise.all([localApp.close(), oidcApp.close()]);
      fs.rmSync(localObjectStoreRoot, { recursive: true, force: true });
      fs.rmSync(oidcObjectStoreRoot, { recursive: true, force: true });
    }
  });

  it('allows maintainers to mutate collaboration resources while approval stays approver-only', async () => {
    const accountRepository = createAccountRepository();
    const maintainer = await accountRepository.createMember({
      orgId: '00000000-0000-0000-0000-000000000001',
      email: 'maintainer@example.test',
      displayName: 'Maintainer',
      role: 'maintainer',
      passwordHash: null,
    });
    const sessionToken = generateSessionToken();
    await accountRepository.createSession({
      userId: maintainer.user.id,
      activeOrgId: maintainer.membership.orgId,
      tokenHash: hashSessionToken(sessionToken),
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
    });
    const app = buildControlPlaneApp({
      authMode: 'local',
      accountRepository,
      objectStoreRoot: fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-maintainer-')),
    });
    const headers = { cookie: serializeSessionCookie(sessionToken) };
    try {
      const comment = await app.inject({
        method: 'POST',
        url: '/api/v1/runs/missing-run/comments',
        headers,
        payload: { generation: 1, filePath: 'src/review.ts', lineNumber: 1, body: 'Maintainer comment' },
      });
      expect(comment.statusCode).not.toBe(403);
      const defectComment = await app.inject({
        method: 'POST',
        url: '/api/v1/requirements/missing-requirement/defects/missing-defect/comments',
        headers,
        payload: { body: 'Maintainer defect comment' },
      });
      expect(defectComment.statusCode).not.toBe(403);
      const approve = await app.inject({
        method: 'POST',
        url: '/api/v1/runs/missing-run/approve',
        headers,
        payload: {},
      });
      expect(approve.statusCode).toBe(403);
    } finally {
      await app.close();
    }
  });

  it('supports topic, clarification, revision, files, comments, and g+1 review feedback', async () => {
    const tempRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), 'aidevos-collaboration-api-'),
    );
    const repoRoot = path.join(tempRoot, 'repo');
    const objectStoreRoot = path.join(tempRoot, 'objects');
    const changeKey = '058a-collaboration-test';
    const changeDir = path.join(repoRoot, 'openspec', 'changes', changeKey);
    const specsDir = path.join(changeDir, 'specs');
    fs.mkdirSync(specsDir, { recursive: true });
    fs.mkdirSync(objectStoreRoot, { recursive: true });
    fs.writeFileSync(
      path.join(changeDir, 'proposal.md'),
      '# Proposal: Collaboration\n\n## Acceptance Criteria\n- Collaboration works\n',
    );
    fs.writeFileSync(
      path.join(specsDir, 'spec.md'),
      '# Spec: Collaboration\n\n## Requirement\n- Preserve SHA fencing\n',
    );

    const issueIntakeRepository = new InMemoryIssueIntakeRepository();
    const specStore = new InMemorySpecStore();
    const app = buildControlPlaneApp({
      authMode: 'dev',
      objectStoreRoot,
      issueIntakeRepository,
      specStore,
    });

    try {
      const projectResponse = await app.inject({
        method: 'POST',
        url: '/api/v1/projects',
        payload: {
          forgeKind: 'github',
          forgeInstance: 'github.com',
          forgeRepoId: 'acme/collaboration',
          defaultBranch: 'main',
          localRepoPath: repoRoot,
        },
      });
      expect(projectResponse.statusCode).toBe(201);
      const projectId = projectResponse.json().id as string;

      const createdSpec = specRevision(projectId, {
        id: crypto.randomUUID(),
        changeKey,
        bundleUri: 'memory://058a-collaboration-test',
      });
      await specStore.insertSpecRevision(createdSpec);

      const topicResponse = await app.inject({
        method: 'POST',
        url: `/api/v1/projects/${projectId}/issue-intakes`,
        payload: {
          title: 'Add collaboration APIs',
          body: 'Keep collaboration inside the console.',
          profile: 'feature',
          sourceKind: 'github',
        },
      });
      expect(topicResponse.statusCode).toBe(201);
      const intake = topicResponse.json().intake;
      expect(intake).toMatchObject({
        issueNumber: 'local-1',
        phase: 'triage_queued',
        profile: 'feature',
        autoImplRequested: false,
      });
      expect(intake.metadata).toMatchObject({
        body: 'Keep collaboration inside the console.',
        createdFromConsole: true,
        createdBy: 'dev-operator@local',
      });

      expect(
        (
          await issueIntakeRepository.transitionPhase({
            orgId: intake.orgId,
            intakeId: intake.id,
            expectedPhase: 'triage_queued',
            nextPhase: 'awaiting_clarification',
          })
        )?.phase,
      ).toBe('awaiting_clarification');
      const clarifyResponse = await app.inject({
        method: 'POST',
        url: `/api/v1/projects/${projectId}/issue-intakes/${intake.id}/clarify`,
        payload: {
          answers: [{ question: 'Which generation?', answer: 'g+1 rework' }],
          body: 'Include every inline review comment.',
        },
      });
      expect(clarifyResponse.statusCode).toBe(200);
      expect(clarifyResponse.json().intake).toMatchObject({
        phase: 'spec_authoring',
        clarificationsLeft: 1,
      });
      expect(
        clarifyResponse.json().intake.metadata.clarifications[0],
      ).toMatchObject({
        submittedBy: 'dev-operator@local',
        answers: [{ question: 'Which generation?', answer: 'g+1 rework' }],
        body: 'Include every inline review comment.',
      });

      expect(
        (
          await issueIntakeRepository.transitionPhase({
            orgId: intake.orgId,
            intakeId: intake.id,
            expectedPhase: 'spec_authoring',
            nextPhase: 'spec_pr_open',
          })
        )?.phase,
      ).toBe('spec_pr_open');
      const revisionResponse = await app.inject({
        method: 'POST',
        url: `/api/v1/projects/${projectId}/issue-intakes/${intake.id}/revise-spec`,
        payload: { feedback: 'Clarify fail-closed generation binding.' },
      });
      expect(revisionResponse.statusCode).toBe(200);
      expect(revisionResponse.json().intake.phase).toBe('superseding');
      expect(
        revisionResponse.json().intake.metadata.revisionFeedback[0],
      ).toMatchObject({
        submittedBy: 'dev-operator@local',
        feedback: 'Clarify fail-closed generation binding.',
      });

      const filesResponse = await app.inject({
        method: 'GET',
        url: `/api/v1/projects/${projectId}/specs/${createdSpec.id}/files`,
      });
      expect(filesResponse.statusCode).toBe(200);
      expect(filesResponse.json()).toMatchObject({
        specId: createdSpec.id,
        changeKey,
        revision: 1,
      });
      expect(filesResponse.json().files).toEqual([
        {
          path: 'proposal.md',
          content: '# Proposal: Collaboration\n\n## Acceptance Criteria\n- Collaboration works\n',
        },
        {
          path: 'specs/spec.md',
          content: '# Spec: Collaboration\n\n## Requirement\n- Preserve SHA fencing\n',
        },
      ]);

      const bundleSpecDir = path.join(objectStoreRoot, 'specs');
      fs.mkdirSync(bundleSpecDir, { recursive: true });
      const bundlePath = path.join(bundleSpecDir, '058a-bundle.json');
      fs.writeFileSync(
        bundlePath,
        JSON.stringify({
          version: 1,
          changeKey: '058a-bundle',
          files: [{ path: 'proposal.md', content: '# Frozen Proposal\n' }],
        }),
      );
      const bundledSpec = specRevision(projectId, {
        id: crypto.randomUUID(),
        changeKey: '058a-bundle',
        bundleUri: `file://${bundlePath}`,
      });
      await specStore.insertSpecRevision(bundledSpec);
      const bundledFiles = await app.inject({
        method: 'GET',
        url: `/api/v1/projects/${projectId}/specs/${bundledSpec.id}/files`,
      });
      expect(bundledFiles.statusCode).toBe(200);
      expect(bundledFiles.json().files).toEqual([
        { path: 'proposal.md', content: '# Frozen Proposal\n' },
      ]);

      const traversal = await app.inject({
        method: 'GET',
        url: `/api/v1/projects/${projectId}/specs/${createdSpec.id}/files?path=${encodeURIComponent('../secret.md')}`,
      });
      expect(traversal.statusCode).toBe(400);
      expect(traversal.json().error).toBe('path_traversal_forbidden');
      const outsideSecret = path.join(tempRoot, 'secret.md');
      fs.writeFileSync(outsideSecret, '# Secret\n');
      fs.symlinkSync(outsideSecret, path.join(changeDir, 'linked.md'));
      const symlinkEscape = await app.inject({
        method: 'GET',
        url: `/api/v1/projects/${projectId}/specs/${createdSpec.id}/files`,
      });
      expect(symlinkEscape.statusCode).toBe(400);
      expect(symlinkEscape.json().error).toBe('symlink_escape_forbidden');
      fs.rmSync(path.join(changeDir, 'linked.md'));

      const runResponse = await app.inject({
        method: 'POST',
        url: '/api/v1/runs',
        payload: {
          projectId,
          specId: createdSpec.id,
          templateSlug: 'standard-feature',
          requestKey: 'collaboration-request-changes',
          gatewayRoute: '/routes/implement-primary',
          wireApi: 'chat',
          reviewerGatewayRoute: '/routes/reviewer-independent',
        },
      });
      expect(runResponse.statusCode).toBe(201);
      const runId = runResponse.json().run.id as string;

      const commentResponse = await app.inject({
        method: 'POST',
        url: `/api/v1/runs/${runId}/comments`,
        payload: {
          generation: 1,
          filePath: 'apps/control-plane/src/collaboration-routes.ts',
          lineNumber: 42,
          body: 'Keep this validation fail-closed.',
        },
      });
      expect(commentResponse.statusCode).toBe(201);
      expect(commentResponse.json().comment).toMatchObject({
        runId,
        generation: 1,
        filePath: 'apps/control-plane/src/collaboration-routes.ts',
        lineNumber: 42,
        body: 'Keep this validation fail-closed.',
        authorSubject: 'dev-operator@local',
      });
      const commentsResponse = await app.inject({
        method: 'GET',
        url: `/api/v1/runs/${runId}/comments?generation=1`,
      });
      expect(commentsResponse.statusCode).toBe(200);
      expect(commentsResponse.json().comments).toHaveLength(1);

      const staleGeneration = await app.inject({
        method: 'POST',
        url: `/api/v1/runs/${runId}/request-changes`,
        payload: {
          expectedGeneration: 2,
          expectedHeadSha: 'b'.repeat(40),
          summary: 'Please revise.',
        },
      });
      expect(staleGeneration.statusCode).toBe(412);
      expect(staleGeneration.json().error).toBe('generation_mismatch');
      const staleHead = await app.inject({
        method: 'POST',
        url: `/api/v1/runs/${runId}/request-changes`,
        payload: {
          expectedGeneration: 1,
          expectedHeadSha: 'a'.repeat(40),
          summary: 'Please revise.',
        },
      });
      expect(staleHead.statusCode).toBe(412);
      expect(staleHead.json().error).toBe('head_sha_mismatch');

      const firstClaim = (
        await app.inject({
          method: 'POST',
          url: '/api/v1/worker/claim',
          payload: { workerId: 'collaboration-worker-g1' },
        })
      ).json().claimed;
      expect(firstClaim.task.nodeKey).toBe('implement');
      expect(firstClaim.task.input).toMatchObject({
        gatewayRoute: '/routes/implement-primary',
        wireApi: 'chat',
      });
      expect(firstClaim.previousFailureFeedback).toEqual([]);
      const completeResponse = await app.inject({
        method: 'POST',
        url: '/api/v1/worker/complete',
        payload: {
          orgId: firstClaim.run.orgId,
          runId,
          taskId: firstClaim.task.id,
          generation: 1,
          leaseEpoch: firstClaim.task.leaseEpoch,
          leaseOwner: 'collaboration-worker-g1',
          status: 'succeeded',
          headSha: 'b'.repeat(40),
          diffSha: 'c'.repeat(64),
        },
      });
      expect(completeResponse.statusCode).toBe(200);

      const staleDiff = await app.inject({
        method: 'POST',
        url: `/api/v1/runs/${runId}/request-changes`,
        payload: {
          expectedGeneration: 1,
          expectedHeadSha: 'b'.repeat(40),
          expectedDiffSha: 'd'.repeat(64),
          summary: 'Please revise.',
        },
      });
      expect(staleDiff.statusCode).toBe(412);
      expect(staleDiff.json().error).toBe('diff_sha_mismatch');

      const changesResponse = await app.inject({
        method: 'POST',
        url: `/api/v1/runs/${runId}/request-changes`,
        payload: {
          expectedGeneration: 1,
          expectedHeadSha: 'b'.repeat(40),
          summary: 'Tighten generation fencing and preserve review context.',
          comments: [
            {
              filePath: 'apps/control-plane/src/collaboration-routes.ts',
              lineNumber: 120,
              body: 'Verify expectedDiffSha before rebase.',
            },
          ],
        },
      });
      expect(changesResponse.statusCode).toBe(200);
      expect(changesResponse.json()).toMatchObject({
        ok: true,
        commentsAdded: 1,
        run: { id: runId, generation: 2 },
      });

      const allComments = await app.inject({
        method: 'GET',
        url: `/api/v1/runs/${runId}/comments?generation=1`,
      });
      expect(allComments.json().comments).toHaveLength(2);
      const secondClaim = (
        await app.inject({
          method: 'POST',
          url: '/api/v1/worker/claim',
          payload: { workerId: 'collaboration-worker-g2' },
        })
      ).json().claimed;
      expect(secondClaim.run.generation).toBe(2);
      expect(secondClaim.task.generation).toBe(2);
      expect(secondClaim.previousFailureFeedback).toContainEqual(
        expect.objectContaining({
          generation: 1,
          kind: 'human_review',
          slot: 'human-review-g1',
          summary: 'Tighten generation fencing and preserve review context.',
          comments: [
            {
              filePath: 'apps/control-plane/src/collaboration-routes.ts',
              lineNumber: 120,
              body: 'Verify expectedDiffSha before rebase.',
            },
          ],
        }),
      );

      const crossReviewRun = await app.inject({
        method: 'POST',
        url: '/api/v1/runs',
        payload: {
          projectId,
          specId: createdSpec.id,
          templateSlug: 'cross-model-hardening',
          requestKey: 'collaboration-gateway-routing',
          gatewayRoute: '/routes/implement-primary',
          wireApi: 'responses',
          reviewerGatewayRoute: '/routes/reviewer-independent',
        },
      });
      expect(crossReviewRun.statusCode).toBe(201);
      const crossReviewDetail = await app.inject({
        method: 'GET',
        url: `/api/v1/runs/${crossReviewRun.json().run.id}`,
      });
      const crossReviewTasks = crossReviewDetail.json().tasks as Array<{
        nodeKey: string;
        input: Record<string, unknown>;
      }>;
      expect(
        crossReviewTasks.find((task) => task.nodeKey === 'implement')?.input,
      ).toMatchObject({
        gatewayRoute: '/routes/implement-primary',
        wireApi: 'responses',
      });
      expect(
        crossReviewTasks.find((task) => task.nodeKey === 'cross_review')?.input,
      ).toMatchObject({
        gatewayRoute: '/routes/reviewer-independent',
        wireApi: 'responses',
      });

      const routedBatch = await app.inject({
        method: 'POST',
        url: '/api/v1/batches',
        payload: {
          projectId,
          specIds: [createdSpec.id],
          templateSlug: 'cross-model-hardening',
          enforceWaveBarrier: false,
          gatewayRoute: '/routes/batch-implement',
          wireApi: 'chat',
          reviewerGatewayRoute: '/routes/batch-reviewer',
        },
      });
      expect(routedBatch.statusCode).toBe(201);
      const batchRunId = routedBatch.json().runs[0].id as string;
      const batchDetail = await app.inject({
        method: 'GET',
        url: `/api/v1/runs/${batchRunId}`,
      });
      const batchTasks = batchDetail.json().tasks as Array<{
        nodeKey: string;
        input: Record<string, unknown>;
      }>;
      expect(
        batchTasks.find((task) => task.nodeKey === 'implement')?.input,
      ).toMatchObject({
        gatewayRoute: '/routes/batch-implement',
        wireApi: 'chat',
      });
      expect(
        batchTasks.find((task) => task.nodeKey === 'cross_review')?.input,
      ).toMatchObject({
        gatewayRoute: '/routes/batch-reviewer',
        wireApi: 'chat',
      });

      const rawSecret = await app.inject({
        method: 'POST',
        url: `/api/v1/runs/${runId}/comments`,
        payload: {
          filePath: 'src/a.ts',
          lineNumber: 1,
          body: 'review',
          apiKey: 'sk-must-not-be-accepted',
        },
      });
      expect(rawSecret.statusCode).toBe(400);
      expect(rawSecret.json().error).toBe('raw_secret_forbidden');
    } finally {
      await app.close();
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('persists comments through withOrgTransaction and rejects non-approver review decisions', async () => {
    const queries: Array<{ sql: string; params?: unknown[] }> = [];
    const rows: Record<string, unknown>[] = [];
    const client = {
      async query(sql: string, params?: unknown[]) {
        queries.push({ sql, params });
        const normalized = sql.trim().replace(/\s+/g, ' ');
        if (normalized.startsWith('INSERT INTO review_comments')) {
          const row = {
            org_id: params?.[0],
            id: params?.[1],
            run_id: params?.[2],
            generation: params?.[3],
            file_path: params?.[4],
            line_number: params?.[5],
            body: params?.[6],
            author_subject: params?.[7],
            created_at: params?.[8],
          };
          rows.push(row);
          return { rows: [row] };
        }
        if (normalized.startsWith('SELECT * FROM review_comments')) {
          return { rows: [...rows] };
        }
        return { rows: [] };
      },
      release() {},
    };
    const pool = {
      async connect() {
        return client;
      },
    } as unknown as Pool;

    const issueIntakeRepository = new InMemoryIssueIntakeRepository();
    const specStore = new InMemorySpecStore();
    const runId = crypto.randomUUID();
    const runDetail = {
      run: {
        id: runId,
        orgId: 'pg-org',
        projectId: 'pg-project',
        specId: 'pg-spec',
        runKind: 'implementation',
        specChangeKey: '058a-pg',
        templateId: 'template',
        requestKey: 'pg-review',
        inputSha: 'a'.repeat(64),
        targetRef: 'refs/heads/main',
        sourceRef: 'refs/heads/ai-delivery/org/run/g1',
        baseSha: '1'.repeat(40),
        headSha: null,
        diffSha: null,
        generation: 1,
        state: 'queued',
        reworkLeft: 2,
        deadlineAt: new Date(Date.now() + 60_000).toISOString(),
        createdAt: new Date().toISOString(),
      },
      tasks: [],
    };
    const deps = {
      pool,
      authMode: 'oidc',
      issueIntakeRepository,
      specStore,
      orchestrator: {
        getRun: async () => runDetail,
        rebaseRun: async () => ({ ok: false as const, reason: 'unused' }),
      },
      publisher: {
        appendAudit: () => undefined,
        recordEvidenceDurable: async () => {
          throw new Error('unused');
        },
      },
      resolveOrgId: () => 'pg-org',
      resolveActor: () => 'pg-reviewer',
      hasApproverRole: () => false,
    } as unknown as RegisterCollaborationRoutesDeps;
    const app = Fastify();
    registerCollaborationRoutes(app, deps);

    try {
      const created = await app.inject({
        method: 'POST',
        url: `/api/v1/runs/${runId}/comments`,
        payload: {
          filePath: 'src/review.ts',
          lineNumber: 9,
          body: 'PostgreSQL review comment',
        },
      });
      expect(created.statusCode).toBe(201);
      expect(created.json().comment).toMatchObject({
        orgId: 'pg-org',
        runId,
        generation: 1,
        body: 'PostgreSQL review comment',
      });
      const listed = await app.inject({
        method: 'GET',
        url: `/api/v1/runs/${runId}/comments`,
      });
      expect(listed.statusCode).toBe(200);
      expect(listed.json().comments).toHaveLength(1);

      const rejected = await app.inject({
        method: 'POST',
        url: `/api/v1/runs/${runId}/request-changes`,
        payload: {
          expectedGeneration: 1,
          expectedHeadSha: 'b'.repeat(40),
          summary: 'Must not pass RBAC.',
        },
      });
      expect(rejected.statusCode).toBe(403);
      expect(rejected.json().error).toBe('approver_role_required');

      expect(
        queries.some(
          (query) =>
            query.sql.includes("SELECT set_config('app.org_id'") &&
            query.params?.[0] === 'pg-org',
        ),
      ).toBe(true);
      expect(
        queries.filter((query) => query.sql.includes('review_comments')).length,
      ).toBeGreaterThanOrEqual(2);
    } finally {
      await app.close();
    }
  });
});
