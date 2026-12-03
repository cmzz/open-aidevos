import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import type { Pool } from 'pg';
import { describe, expect, it } from 'vitest';
import { buildControlPlaneApp } from './app.js';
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

describe('058a Human-AI Collaboration APIs', () => {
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
