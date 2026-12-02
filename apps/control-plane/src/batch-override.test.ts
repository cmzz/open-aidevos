import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { WorkflowDefinition } from '@aidevos-open/contracts';
import type {
  PgOrchestrationRepository,
  RunRow,
  TaskEdgeRow,
  TaskRow,
} from '@aidevos-open/db';
import { validateAndCompileWorkflow } from '@aidevos-open/openspec';
import { DagSchedulerEngine } from '@aidevos-open/orchestration';
import { describe, expect, it } from 'vitest';
import { buildControlPlaneApp } from './app.js';
import {
  ControlPlaneOrchestrator,
  type OrchestratorTemplateView,
} from './orchestrator-store.js';

type TaskView = {
  nodeKey: string;
  input: Record<string, unknown>;
};

type ClaimView = {
  run: {
    id: string;
    orgId: string;
    generation: number;
  };
  task: {
    id: string;
    nodeKey: string;
    generation: number;
    leaseEpoch: number;
    input: Record<string, unknown>;
  };
};

function makeCrossModelTemplate(orgId: string): OrchestratorTemplateView {
  const definition: WorkflowDefinition = {
    slug: 'cross-model-hardening',
    version: 1,
    name: 'Cross Model Hardening',
    nodes: [
      {
        key: 'implement',
        kind: 'agent',
        role: 'implement',
        backend: 'demo',
        modelRoute: 'coding-primary',
        network: 'gateway-only',
      },
      {
        key: 'cross_review',
        kind: 'agent',
        role: 'cross_review',
        backend: 'codex',
        modelRoute: 'review-independent',
        network: 'gateway-only',
        readOnly: true,
      },
    ],
    edges: [
      { from: 'implement', to: 'cross_review', kind: 'success', maxLoops: 0 },
    ],
  };
  const compiled = validateAndCompileWorkflow(definition);

  return {
    orgId,
    id: 'template-cross-model-hardening',
    slug: definition.slug,
    version: definition.version,
    definition,
    definitionSha: compiled.definitionSha,
    compiled,
  };
}

function findTask(tasks: TaskView[], nodeKey: string): TaskView {
  const task = tasks.find((candidate) => candidate.nodeKey === nodeKey);
  if (!task) throw new Error(`Missing ${nodeKey} task`);
  return task;
}

describe('batch model override wiring', () => {
  it('accepts canonical and legacy batch override fields without clobbering cross_review', async () => {
    const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-batch-overrides-'));
    const repositoryRoot = path.join(temporaryRoot, 'repository');
    const changeDirectory = path.join(
      repositoryRoot,
      'openspec',
      'changes',
      '049a-cross-review-model-routing-and-batch-override-wiring',
    );
    fs.mkdirSync(changeDirectory, { recursive: true });
    fs.writeFileSync(
      path.join(changeDirectory, 'proposal.md'),
      [
        '# Proposal: Cross Review Model Routing',
        '',
        '## Target Paths',
        '- `src/service.ts`',
        '',
        '## Acceptance Criteria',
        '- Cross-review model routing remains independent.',
        '',
        '## Verification Commands',
        '- `pnpm test`',
        '',
      ].join('\n'),
    );

    const app = buildControlPlaneApp({
      authMode: 'dev',
      objectStoreRoot: path.join(temporaryRoot, 'objects'),
    });

    try {
      const projectResponse = await app.inject({
        method: 'POST',
        url: '/api/v1/projects',
        payload: {
          forgeKind: 'github',
          forgeInstance: 'github.com',
          forgeRepoId: 'acme/cross-review-overrides',
          defaultBranch: 'main',
          localRepoPath: repositoryRoot,
        },
      });
      expect(projectResponse.statusCode).toBe(201);
      const project = projectResponse.json() as { id: string };

      const syncResponse = await app.inject({
        method: 'POST',
        url: `/api/v1/projects/${project.id}/sync-specs`,
        payload: { sourceSha: 'a'.repeat(40) },
      });
      const sync = syncResponse.json() as {
        created: Array<{ id: string }>;
      };
      const specId = sync.created[0]?.id;
      expect(specId).toBeDefined();

      const canonicalBatchResponse = await app.inject({
        method: 'POST',
        url: '/api/v1/batches',
        payload: {
          projectId: project.id,
          specIds: [specId],
          templateSlug: 'cross-model-hardening',
          enforceWaveBarrier: false,
          agentBackend: 'codex',
          agentModel: '1zheai/mimo-v2.6-pro',
          reviewerModel: 'auto/gpt-5.6-sol',
        },
      });
      expect(canonicalBatchResponse.statusCode).toBe(201);
      const canonicalBatch = canonicalBatchResponse.json() as {
        runs: Array<{ id: string }>;
      };
      const canonicalDetailResponse = await app.inject({
        method: 'GET',
        url: `/api/v1/runs/${canonicalBatch.runs[0]?.id}`,
      });
      const canonicalTasks = (canonicalDetailResponse.json() as { tasks: TaskView[] }).tasks;
      const canonicalImplement = findTask(canonicalTasks, 'implement');
      const canonicalReview = findTask(canonicalTasks, 'cross_review');

      expect(canonicalImplement.input).toMatchObject({
        backend: 'codex',
        model: '1zheai/mimo-v2.6-pro',
      });
      expect(canonicalReview.input).toMatchObject({
        model: 'auto/gpt-5.6-sol',
        modelRoute: 'review-independent',
        readOnly: true,
      });
      expect(canonicalReview.input.model).not.toBe(canonicalImplement.input.model);

      const legacyBatchResponse = await app.inject({
        method: 'POST',
        url: '/api/v1/batches',
        payload: {
          projectId: project.id,
          specIds: [specId],
          templateSlug: 'cross-model-hardening',
          enforceWaveBarrier: false,
          backendOverride: 'claude-code',
          modelOverride: 'claude-sonnet-5',
        },
      });
      expect(legacyBatchResponse.statusCode).toBe(201);
      const legacyBatch = legacyBatchResponse.json() as {
        runs: Array<{ id: string }>;
      };
      const legacyDetailResponse = await app.inject({
        method: 'GET',
        url: `/api/v1/runs/${legacyBatch.runs[0]?.id}`,
      });
      const legacyTasks = (legacyDetailResponse.json() as { tasks: TaskView[] }).tasks;
      const legacyImplement = findTask(legacyTasks, 'implement');
      const legacyReview = findTask(legacyTasks, 'cross_review');

      expect(legacyImplement.input).toMatchObject({
        backend: 'claude-code',
        model: 'claude-sonnet-5',
      });
      expect(legacyReview.input).toMatchObject({
        modelRoute: 'review-independent',
        readOnly: true,
      });
      expect(legacyReview.input.model).toBeUndefined();
      expect(legacyReview.input.model).not.toBe(legacyImplement.input.model);

      const runResponse = await app.inject({
        method: 'POST',
        url: '/api/v1/runs',
        payload: {
          projectId: project.id,
          specId,
          templateSlug: 'cross-model-hardening',
          backendOverride: 'opencode',
          modelOverride: 'google/gemini-3-pro',
          reviewerModel: '1zheai/mimo-v2.6-pro',
        },
      });
      expect(runResponse.statusCode).toBe(201);
      const createdRun = (runResponse.json() as { run: { id: string } }).run;
      const runDetailResponse = await app.inject({
        method: 'GET',
        url: `/api/v1/runs/${createdRun.id}`,
      });
      const runTasks = (runDetailResponse.json() as { tasks: TaskView[] }).tasks;
      expect(findTask(runTasks, 'implement').input).toMatchObject({
        backend: 'opencode',
        model: 'google/gemini-3-pro',
      });
      expect(findTask(runTasks, 'cross_review').input).toMatchObject({
        model: '1zheai/mimo-v2.6-pro',
        modelRoute: 'review-independent',
      });
    } finally {
      await app.close();
      fs.rmSync(temporaryRoot, { recursive: true, force: true });
    }
  });

  it('attaches bounded current-generation verify evidence to cross_review claims', async () => {
    const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-offline-summary-'));
    const repositoryRoot = path.join(temporaryRoot, 'repository');
    const changeDirectory = path.join(
      repositoryRoot,
      'openspec',
      'changes',
      '051-wire-offline-verification-summary-into-spec-auditor',
    );
    fs.mkdirSync(changeDirectory, { recursive: true });
    fs.writeFileSync(
      path.join(changeDirectory, 'proposal.md'),
      [
        '# Proposal: Offline Verification Summary Wiring',
        '',
        '## Target Paths',
        '- `apps/control-plane/src/app.ts`',
        '',
        '## Acceptance Criteria',
        '- Cross-review claims include current offline verification evidence.',
        '',
        '## Verification Commands',
        '- `pnpm typecheck`',
        '- `pnpm test`',
        '',
      ].join('\n'),
    );

    const app = buildControlPlaneApp({
      authMode: 'dev',
      objectStoreRoot: path.join(temporaryRoot, 'objects'),
    });

    try {
      const projectResponse = await app.inject({
        method: 'POST',
        url: '/api/v1/projects',
        payload: {
          forgeKind: 'github',
          forgeInstance: 'github.com',
          forgeRepoId: 'acme/offline-verification-summary',
          defaultBranch: 'main',
          localRepoPath: repositoryRoot,
        },
      });
      expect(projectResponse.statusCode).toBe(201);
      const project = projectResponse.json() as { id: string };

      const syncResponse = await app.inject({
        method: 'POST',
        url: `/api/v1/projects/${project.id}/sync-specs`,
        payload: { sourceSha: 'a'.repeat(40) },
      });
      expect(syncResponse.statusCode).toBe(200);
      const sync = syncResponse.json() as {
        created: Array<{ id: string }>;
      };
      const specId = sync.created[0]?.id;
      expect(specId).toBeDefined();

      const runResponse = await app.inject({
        method: 'POST',
        url: '/api/v1/runs',
        payload: {
          projectId: project.id,
          specId,
          templateSlug: 'cross-model-hardening',
        },
      });
      expect(runResponse.statusCode).toBe(201);
      const runId = (runResponse.json() as { run: { id: string } }).run.id;

      const implementClaim = (
        await app.inject({
          method: 'POST',
          url: '/api/v1/worker/claim',
          payload: { workerId: 'w1' },
        })
      ).json().claimed as ClaimView;
      expect(implementClaim.task.nodeKey).toBe('implement');

      const headSha = 'b'.repeat(40);
      const diffSha = 'c'.repeat(64);
      const implementCompletion = await app.inject({
        method: 'POST',
        url: '/api/v1/worker/complete',
        payload: {
          orgId: implementClaim.run.orgId,
          runId,
          taskId: implementClaim.task.id,
          generation: implementClaim.run.generation,
          leaseEpoch: implementClaim.task.leaseEpoch,
          leaseOwner: 'w1',
          status: 'succeeded',
          headSha,
          diffSha,
          unifiedDiff: 'diff --git a/src/service.ts b/src/service.ts\n@@ -1 +1 @@\n-old\n+new\n',
        },
      });
      expect(implementCompletion.statusCode).toBe(200);

      const verifyClaim = (
        await app.inject({
          method: 'POST',
          url: '/api/v1/worker/claim',
          payload: { workerId: 'w1' },
        })
      ).json().claimed as ClaimView;
      expect(verifyClaim.task.nodeKey).toBe('verify');

      const verificationLogs = `BEGIN-DO-NOT-KEEP-${'x'.repeat(5000)}verification-complete`;
      const verifyCompletion = await app.inject({
        method: 'POST',
        url: '/api/v1/worker/complete',
        payload: {
          orgId: verifyClaim.run.orgId,
          runId,
          taskId: verifyClaim.task.id,
          generation: verifyClaim.run.generation,
          leaseEpoch: verifyClaim.task.leaseEpoch,
          leaseOwner: 'w1',
          status: 'succeeded',
          exitCode: 0,
          headSha,
          diffSha,
          output: {
            commands: ['pnpm typecheck', 'pnpm test'],
            toolchainImage: 'node:test',
            exitCode: 0,
            antiLaziness: { allowed: true, violations: [] },
            logs: verificationLogs,
          },
        },
      });
      expect(verifyCompletion.statusCode).toBe(200);

      const reviewClaim = (
        await app.inject({
          method: 'POST',
          url: '/api/v1/worker/claim',
          payload: { workerId: 'w1' },
        })
      ).json().claimed as ClaimView;
      expect(reviewClaim.task.nodeKey).toBe('cross_review');
      expect(reviewClaim.task.input.offlineVerificationSummary).toEqual({
        slot: 'verify-verify',
        generation: 1,
        headSha,
        diffSha,
        exitCode: 0,
        commands: ['pnpm typecheck', 'pnpm test'],
        toolchainImage: 'node:test',
        antiLaziness: { allowed: true, violations: [] },
        logs: expect.any(String),
      });

      const summary = reviewClaim.task.input.offlineVerificationSummary as {
        logs: string;
      };
      expect(summary.logs).toHaveLength(4000);
      expect(summary.logs).toContain('verification-complete');
      expect(summary.logs).not.toContain('BEGIN-DO-NOT-KEEP-');
    } finally {
      await app.close();
      fs.rmSync(temporaryRoot, { recursive: true, force: true });
    }
  });

  it('routes reviewerModel to read-only tasks in PostgreSQL run creation', async () => {
    let postgresTasks: TaskRow[] = [];
    const createRunWithGraph = async (
      _orgId: string,
      run: RunRow,
      tasks: TaskRow[],
      _edges: TaskEdgeRow[],
    ): Promise<{ created: boolean; run: RunRow }> => {
      postgresTasks = tasks;
      return { created: true, run };
    };
    const postgresRepository = {
      createRunWithGraph,
    } as unknown as PgOrchestrationRepository;
    const orchestrator = new ControlPlaneOrchestrator(
      new DagSchedulerEngine(),
      postgresRepository,
      [],
    );

    const template = makeCrossModelTemplate('org-postgres-overrides');
    await orchestrator.createRun({
      orgId: template.orgId,
      projectId: 'project-postgres-overrides',
      specId: 'spec-postgres-overrides',
      specChangeKey: '049a-postgres-overrides',
      specBundleSha: 'a'.repeat(64),
      template,
      requestKey: 'postgres-overrides',
      targetRef: 'refs/heads/main',
      baseSha: 'b'.repeat(40),
      agentOverride: {
        backend: 'codex',
        model: '1zheai/mimo-v2.6-pro',
        reviewerModel: 'auto/gpt-5.6-sol',
      },
    });

    const postgresImplement = findTask(postgresTasks, 'implement');
    const postgresReview = findTask(postgresTasks, 'cross_review');
    expect(postgresImplement.input).toMatchObject({
      backend: 'codex',
      model: '1zheai/mimo-v2.6-pro',
    });
    expect(postgresReview.input).toMatchObject({
      model: 'auto/gpt-5.6-sol',
      modelRoute: 'review-independent',
      readOnly: true,
    });
    expect(postgresReview.input.model).not.toBe(postgresImplement.input.model);
  });
});
