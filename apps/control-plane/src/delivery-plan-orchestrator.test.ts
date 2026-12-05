import crypto from 'node:crypto';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  InMemoryDeliveryPlanRepository,
  type DeliveryPlanItem,
  type DeliveryPlanRepository,
  type IssueIntakeRow,
  type ProductRepository,
  type RequirementRepository,
} from '@aidevos-open/db';
import {
  DeliveryPlanOrchestrator,
  type DispatchSpecAuthoringItemInput,
} from './delivery-plan-orchestrator.js';
import { registerDeliveryPlanRoutes } from './delivery-plan-routes.js';
import { enrichSpecAuthoringClaimContext } from './spec-authoring-lifecycle.js';
import type { IssueIntakeRepository } from './issue-intake-store.js';

const ORG_ID = '00000000-0000-4000-8000-000000000001';
const PRODUCT_ID = '00000000-0000-4000-8000-000000000002';
const REQUIREMENT_ID = '00000000-0000-4000-8000-000000000003';
const SNAPSHOT_ID = '00000000-0000-4000-8000-000000000004';
const PROJECT_A = '00000000-0000-4000-8000-000000000005';
const PROJECT_B = '00000000-0000-4000-8000-000000000006';
const USER_ID = '00000000-0000-4000-8000-000000000007';
const DEFECT_ID = '00000000-0000-4000-8000-000000000008';

const requirement = {
  orgId: ORG_ID,
  productId: PRODUCT_ID,
  id: REQUIREMENT_ID,
  slug: 'checkout-recovery',
  status: 'active',
  latestVersionLabel: 'v3',
  latestSnapshotId: SNAPSHOT_ID,
  confirmedSnapshotId: SNAPSHOT_ID,
  archived: false,
  notes: 'Recover checkout after transient failures',
  module: 'checkout',
  businessTags: ['reliability'],
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
};

const snapshot = {
  orgId: ORG_ID,
  requirementId: REQUIREMENT_ID,
  id: SNAPSHOT_ID,
  requestId: 'snapshot-1',
  versionLabel: 'v3',
  baseSnapshotId: null,
  snapshotSha: 'a'.repeat(64),
  manifestUri: 'memory://manifest',
  aiContextUri: 'memory://context',
  entryPrdPath: 'PRD.md',
  entryDemoPath: 'DEMO.md',
  filesManifest: [],
  changeSummary: 'Recovery behavior',
  changeReason: 'Defect remediation',
  source: 'manual',
  warnings: [],
  changedSections: [],
  submittedByUserId: USER_ID,
  createdAt: '2026-12-01T00:00:00.000Z',
};

function createIssueIntakeRepository(): IssueIntakeRepository & {
  rows: IssueIntakeRow[];
} {
  const rows: IssueIntakeRow[] = [];
  return {
    rows,
    async upsertIntake(input) {
      const existing = rows.find(
        (row) =>
          row.orgId === input.orgId &&
          row.projectId === input.projectId &&
          row.sourceKind === input.sourceKind &&
          row.externalIssueId === input.externalIssueId,
      );
      const now = new Date().toISOString();
      if (existing) {
        Object.assign(existing, input, { updatedAt: now });
        return { ...existing };
      }
      const row: IssueIntakeRow = {
        ...input,
        issueUrl: input.issueUrl ?? null,
        profile: input.profile ?? 'bugfix',
        phase: input.phase ?? 'triage_queued',
        triageCommentId: input.triageCommentId ?? null,
        latestIssueSnapshotSha: input.latestIssueSnapshotSha ?? null,
        clarificationsLeft: input.clarificationsLeft ?? 2,
        autoImplRequested: input.autoImplRequested ?? false,
        deliveryPlanItemId: input.deliveryPlanItemId ?? null,
        metadata: input.metadata ?? {},
        createdAt: now,
        updatedAt: now,
      };
      rows.push(row);
      return { ...row };
    },
    async getIntake(orgId, intakeId) {
      return rows.find((row) => row.orgId === orgId && row.id === intakeId) ?? null;
    },
    async findByExternalIssue(orgId, projectId, sourceKind, externalIssueId) {
      return (
        rows.find(
          (row) =>
            row.orgId === orgId &&
            row.projectId === projectId &&
            row.sourceKind === sourceKind &&
            row.externalIssueId === externalIssueId,
        ) ?? null
      );
    },
    async listProjectIntakes(orgId, projectId) {
      return rows.filter((row) => row.orgId === orgId && row.projectId === projectId);
    },
    async transitionPhase(input) {
      const row = rows.find(
        (candidate) =>
          candidate.orgId === input.orgId &&
          candidate.id === input.intakeId &&
          candidate.phase === input.expectedPhase,
      );
      if (!row) return null;
      row.phase = input.nextPhase;
      return { ...row };
    },
    async updateTriageState(input) {
      const row = rows.find(
        (candidate) =>
          candidate.orgId === input.orgId && candidate.id === input.intakeId,
      );
      if (!row) return null;
      Object.assign(row, input, { updatedAt: new Date().toISOString() });
      return { ...row };
    },
    async reserveChangeKey(input) {
      const row = rows.find(
        (candidate) =>
          candidate.orgId === input.orgId &&
          candidate.id === input.intakeId &&
          candidate.phase !== 'closed',
      );
      if (!row) return null;
      row.reservedChangeKey = input.changeKey;
      return { ...row };
    },
  };
}

function createRequirementRepository(
  overrides: Partial<RequirementRepository> = {},
): RequirementRepository {
  return {
    getRequirement: vi.fn(async () => requirement),
    getSnapshot: vi.fn(async () => snapshot),
    listRequirements: vi.fn(async () => [requirement]),
    getDefect: vi.fn(async () => ({
      orgId: ORG_ID,
      requirementId: REQUIREMENT_ID,
      id: DEFECT_ID,
      snapshotId: SNAPSHOT_ID,
      title: 'Checkout recovery button fails',
      description: 'The retry action does not recover the checkout.',
      priority: 'P1',
      status: 'open',
      attachments: [],
      linkedIssueIntakeId: null,
      createdByUserId: USER_ID,
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    })),
    updateDefect: vi.fn(async (input) => ({
      orgId: ORG_ID,
      requirementId: REQUIREMENT_ID,
      id: input.defectId,
      snapshotId: SNAPSHOT_ID,
      title: 'Checkout recovery button fails',
      description: 'The retry action does not recover the checkout.',
      priority: 'P1',
      status: input.status ?? 'in_progress',
      attachments: [],
      linkedIssueIntakeId: input.linkedIssueIntakeId ?? null,
      createdByUserId: USER_ID,
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: new Date().toISOString(),
    })),
    createComment: vi.fn(async (input) => ({
      orgId: ORG_ID,
      id: crypto.randomUUID(),
      requirementId: input.requirementId,
      targetKind: input.targetKind,
      defectId: input.defectId ?? null,
      parentCommentId: null,
      authorUserId: input.authorUserId,
      body: input.body,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    })),
    ...overrides,
  } as RequirementRepository;
}

function createOrchestratorHarness(
  unlockMode: 'on_pr_merged' | 'on_pr_attested' = 'on_pr_merged',
  items: Array<{
    projectId: string;
    repoRole: string;
    waveIndex: number;
    dependsOnProjectIds?: string[];
  }> = [
    { projectId: PROJECT_A, repoRole: 'api-contract', waveIndex: 1 },
    {
      projectId: PROJECT_B,
      repoRole: 'backend',
      waveIndex: 2,
      dependsOnProjectIds: [PROJECT_A],
    },
  ],
) {
  const deliveryPlanRepository = new InMemoryDeliveryPlanRepository();
  const issueIntakeRepository = createIssueIntakeRepository();
  const dispatchSpecAuthoringItem = vi.fn(
    async (input: DispatchSpecAuthoringItemInput) => ({
      runId: `run-${input.item.id}`,
    }),
  );
  const orchestrator = new DeliveryPlanOrchestrator({
    deliveryPlanRepository,
    requirementRepository: createRequirementRepository(),
    issueIntakeRepository,
    dispatchSpecAuthoringItem,
  });
  return {
    deliveryPlanRepository,
    issueIntakeRepository,
    dispatchSpecAuthoringItem,
    orchestrator,
    async createPlan() {
      return deliveryPlanRepository.createPlan({
        orgId: ORG_ID,
        productId: PRODUCT_ID,
        requirementId: REQUIREMENT_ID,
        snapshotId: SNAPSHOT_ID,
        snapshotSha: 'a'.repeat(64),
        unlockMode,
        initiatedByUserId: USER_ID,
        items,
      });
    },
  };
}

function itemByRole(items: DeliveryPlanItem[], role: string): DeliveryPlanItem {
  return items.find((item) => item.repoRole === role)!;
}

describe('DeliveryPlanOrchestrator', () => {
  it('dispatches ready Wave 1 items with product-requirement intake lineage', async () => {
    const harness = createOrchestratorHarness('on_pr_merged', [
      { projectId: PROJECT_A, repoRole: 'api-contract', waveIndex: 1 },
      { projectId: PROJECT_B, repoRole: 'backend', waveIndex: 1 },
    ]);
    const created = await harness.createPlan();

    const result = await harness.orchestrator.dispatchReadyWaveItems(
      ORG_ID,
      created.plan.id,
      USER_ID,
    );

    expect(result?.dispatchedItemIds).toHaveLength(2);
    expect(result?.errors).toEqual([]);
    expect(harness.dispatchSpecAuthoringItem).toHaveBeenCalledTimes(2);
    expect(harness.issueIntakeRepository.rows).toHaveLength(2);
    expect(harness.issueIntakeRepository.rows[0]).toMatchObject({
      sourceKind: 'product_requirement',
      phase: 'spec_authoring',
      profile: 'feature',
      deliveryPlanItemId: created.items[0]?.id,
    });
    expect(harness.issueIntakeRepository.rows[0]?.metadata).toMatchObject({
      productId: PRODUCT_ID,
      requirementId: REQUIREMENT_ID,
      snapshotId: SNAPSHOT_ID,
      snapshotSha: 'a'.repeat(64),
      planId: created.plan.id,
      planItemId: created.items[0]?.id,
      requirementSnapshotBody: 'Recovery behavior',
    });
    expect(result?.items[0]?.specRunId).toBe(`run-${created.items[0]?.id}`);
    expect(result?.items[0]?.implRunId).toBeNull();

    const replay = await harness.orchestrator.dispatchReadyWaveItems(
      ORG_ID,
      created.plan.id,
      USER_ID,
    );
    expect(replay?.dispatchedItemIds).toEqual([]);
    expect(harness.dispatchSpecAuthoringItem).toHaveBeenCalledTimes(2);
  });

  it('keeps on_pr_merged waves blocked until merge and pins the upstream SHA', async () => {
    const harness = createOrchestratorHarness('on_pr_merged');
    const created = await harness.createPlan();
    const first = await harness.orchestrator.dispatchReadyWaveItems(
      ORG_ID,
      created.plan.id,
      USER_ID,
    );
    const upstream = itemByRole(created.items, 'api-contract');
    const downstream = itemByRole(created.items, 'backend');

    await harness.orchestrator.handleRunLifecycleEvent({
      orgId: ORG_ID,
      runId: `run-${upstream.id}`,
      kind: 'pr_attested',
      headSha: '1'.repeat(40),
      reviewUrl: 'https://forge.example/pr/1',
      actor: USER_ID,
    });
    expect(first?.dispatchedItemIds).toEqual([upstream.id]);
    expect(harness.dispatchSpecAuthoringItem).toHaveBeenCalledTimes(1);
    expect(
      (await harness.deliveryPlanRepository.getPlan(ORG_ID, created.plan.id))?.items.find(
        (item) => item.id === downstream.id,
      )?.state,
    ).toBe('pending_upstream');
    expect((await harness.deliveryPlanRepository.getPlan(ORG_ID, created.plan.id))?.items[0]?.state).toBe('spec_pr_open');

    const specMerged = await harness.orchestrator.handleRunLifecycleEvent({
      orgId: ORG_ID,
      runId: `run-${upstream.id}`,
      kind: 'pr_merged',
      specId: 'spec-1',
      implRunId: 'impl-1',
      actor: USER_ID,
    });
    expect(specMerged.plans[0]?.plan.state).toBe('running');
    expect(specMerged.plans[0]?.items[0]).toMatchObject({
      state: 'impl_running', specId: 'spec-1', implRunId: 'impl-1',
    });
    expect(specMerged.plans[0]?.dispatchedItemIds).toEqual([]);

    const freshOrchestrator = new DeliveryPlanOrchestrator({
      deliveryPlanRepository: harness.deliveryPlanRepository,
      requirementRepository: createRequirementRepository(),
      issueIntakeRepository: harness.issueIntakeRepository,
      dispatchSpecAuthoringItem: harness.dispatchSpecAuthoringItem,
    });
    const merged = await freshOrchestrator.handleRunLifecycleEvent({
      orgId: ORG_ID,
      runId: 'impl-1',
      kind: 'pr_merged',
      headSha: '1'.repeat(40),
      reviewUrl: 'https://forge.example/pr/1',
      actor: USER_ID,
    });
    expect(merged.plans[0]?.dispatchedItemIds).toEqual([downstream.id]);
    expect(
      merged.plans[0]?.items.find((item) => item.id === downstream.id)
        ?.pinnedUpstreamRefs,
    ).toContainEqual({
      upstreamItemId: upstream.id,
      upstreamProjectId: PROJECT_A,
      repoRole: 'api-contract',
      headSha: '1'.repeat(40),
      reviewUrl: 'https://forge.example/pr/1',
    });
  });

  it('unlocks on_pr_attested waves at PR attestation and remains idempotent', async () => {
    const harness = createOrchestratorHarness('on_pr_attested');
    const created = await harness.createPlan();
    await harness.orchestrator.dispatchReadyWaveItems(
      ORG_ID,
      created.plan.id,
      USER_ID,
    );
    const upstream = itemByRole(created.items, 'api-contract');
    const downstream = itemByRole(created.items, 'backend');
    await harness.orchestrator.handleRunLifecycleEvent({
      orgId: ORG_ID, runId: `run-${upstream.id}`, kind: 'spec_pr_merged',
      implRunId: 'impl-2', actor: USER_ID,
    });

    const advanced = await harness.orchestrator.handleRunLifecycleEvent({
      orgId: ORG_ID,
      runId: 'impl-2',
      kind: 'pr_attested',
      headSha: '2'.repeat(40),
      reviewUrl: 'https://forge.example/pr/2',
      actor: USER_ID,
    });
    expect(advanced.plans[0]?.dispatchedItemIds).toEqual([downstream.id]);
    expect(harness.dispatchSpecAuthoringItem).toHaveBeenCalledTimes(2);

    const reconcileOne = await harness.orchestrator.advancePlan(
      ORG_ID,
      created.plan.id,
      USER_ID,
    );
    const reconcileTwo = await harness.orchestrator.advancePlan(
      ORG_ID,
      created.plan.id,
      USER_ID,
    );
    expect(reconcileOne?.dispatchedItemIds).toEqual([]);
    expect(reconcileTwo?.dispatchedItemIds).toEqual([]);
    expect(harness.dispatchSpecAuthoringItem).toHaveBeenCalledTimes(2);
  });

  it('isolates sibling dispatch failures and records partial_failed state', async () => {
    const harness = createOrchestratorHarness('on_pr_merged', [
      { projectId: PROJECT_A, repoRole: 'api-contract', waveIndex: 1 },
      { projectId: PROJECT_B, repoRole: 'backend', waveIndex: 1 },
    ]);
    harness.dispatchSpecAuthoringItem.mockImplementation(async (input) => {
      if (input.item.repoRole === 'backend') throw new Error('dispatch backend failed');
      return { runId: `run-${input.item.id}` };
    });
    const created = await harness.createPlan();

    const result = await harness.orchestrator.dispatchReadyWaveItems(
      ORG_ID,
      created.plan.id,
      USER_ID,
    );

    expect(result?.plan.state).toBe('partial_failed');
    expect(result?.dispatchedItemIds).toEqual([
      itemByRole(created.items, 'api-contract').id,
    ]);
    expect(result?.errors).toEqual([
      {
        itemId: itemByRole(created.items, 'backend').id,
        message: 'dispatch backend failed',
      },
    ]);
    expect(
      result?.items.find(
        (item) => item.id === itemByRole(created.items, 'backend').id,
      )?.state,
    ).toBe('failed');
  });

  it('transitions the plan to completed after every item merges', async () => {
    const harness = createOrchestratorHarness('on_pr_merged', [
      { projectId: PROJECT_A, repoRole: 'backend', waveIndex: 1 },
    ]);
    const created = await harness.createPlan();
    await harness.orchestrator.dispatchReadyWaveItems(
      ORG_ID,
      created.plan.id,
      USER_ID,
    );
    const item = created.items[0]!;
    await harness.orchestrator.handleRunLifecycleEvent({
      orgId: ORG_ID, runId: `run-${item.id}`, kind: 'spec_pr_merged',
      implRunId: 'impl-3', actor: USER_ID,
    });

    const result = await harness.orchestrator.handleRunLifecycleEvent({
      orgId: ORG_ID,
      runId: 'impl-3',
      kind: 'pr_merged',
      headSha: '3'.repeat(40),
      reviewUrl: 'https://forge.example/pr/3',
      actor: USER_ID,
    });

    expect(result.plans[0]?.plan.state).toBe('completed');
    expect(result.plans[0]?.items[0]?.state).toBe('merged');
  });

  it('blocks a downstream wave when an implementation merge has no durable SHA', async () => {
    const harness = createOrchestratorHarness();
    const created = await harness.createPlan();
    await harness.orchestrator.dispatchReadyWaveItems(ORG_ID, created.plan.id, USER_ID);
    const upstream = itemByRole(created.items, 'api-contract');
    await harness.orchestrator.handleRunLifecycleEvent({
      orgId: ORG_ID, runId: `run-${upstream.id}`, kind: 'spec_pr_merged',
      implRunId: 'impl-missing-sha', actor: USER_ID,
    });
    const merged = await harness.orchestrator.handleRunLifecycleEvent({
      orgId: ORG_ID, runId: 'impl-missing-sha', kind: 'pr_merged', actor: USER_ID,
    });
    expect(merged.plans[0]?.dispatchedItemIds).toEqual([]);
    expect(itemByRole(merged.plans[0]!.items, 'backend').state).toBe('pending_upstream');
  });

  it('marks a failed run and its plan partial_failed', async () => {
    const harness = createOrchestratorHarness();
    const created = await harness.createPlan();
    await harness.orchestrator.dispatchReadyWaveItems(ORG_ID, created.plan.id, USER_ID);
    const upstream = itemByRole(created.items, 'api-contract');
    const failed = await harness.orchestrator.handleRunLifecycleEvent({
      orgId: ORG_ID, runId: `run-${upstream.id}`, kind: 'failed', actor: USER_ID,
    });
    expect(failed.plans[0]?.plan.state).toBe('partial_failed');
    expect(failed.plans[0]?.items[0]?.state).toBe('failed');
  });

  it('forwards requirement body and pinned upstream refs into authoring context', async () => {
    const harness = createOrchestratorHarness();
    const created = await harness.createPlan();
    await harness.orchestrator.dispatchReadyWaveItems(ORG_ID, created.plan.id, USER_ID);
    const intake = harness.issueIntakeRepository.rows[0]!;
    intake.metadata.requirementSnapshotBody = '# Requirement\nRecover checkout';
    intake.metadata.pinnedUpstreamRefs = [{ headSha: 'a'.repeat(40) }];
    const context = enrichSpecAuthoringClaimContext({
      claimed: { run: { specChangeKey: 'delivery-change' } },
      intake, evidence: [], existingChangeKeys: [],
    });
    expect(context.issueSnapshot.body).toBe('# Requirement\nRecover checkout');
    expect(context.pinnedUpstreamRefs).toEqual([{ headSha: 'a'.repeat(40) }]);
  });
});

interface RouteHarness {
  app: FastifyInstance;
  deliveryPlanRepository: DeliveryPlanRepository;
  issueIntakeRepository: ReturnType<typeof createIssueIntakeRepository>;
  setRole: (role: 'maintainer' | 'reviewer') => void;
}

async function createRouteHarness(): Promise<RouteHarness> {
  const app = Fastify();
  const deliveryPlanRepository = new InMemoryDeliveryPlanRepository();
  const issueIntakeRepository = createIssueIntakeRepository();
  const requirementRepository = createRequirementRepository();
  let role: 'maintainer' | 'reviewer' = 'maintainer';
  const productRepository = {
    getProduct: vi.fn(async () => ({
      orgId: ORG_ID,
      id: PRODUCT_ID,
      name: 'Checkout',
      members: [
        { projectId: PROJECT_A, repoRole: 'api-contract' },
        { projectId: PROJECT_B, repoRole: 'backend' },
      ],
      edges: [{ upstreamProjectId: PROJECT_A, downstreamProjectId: PROJECT_B }],
    })),
  } as unknown as ProductRepository;
  const orchestrator = new DeliveryPlanOrchestrator({
    deliveryPlanRepository,
    requirementRepository,
    issueIntakeRepository,
    dispatchSpecAuthoringItem: async (input) => ({ runId: `run-${input.item.id}` }),
  });
  registerDeliveryPlanRoutes(app, {
    deliveryPlanRepository,
    productRepository,
    requirementRepository,
    orchestrator,
    resolveOrgId: () => ORG_ID,
    resolveRole: () => role,
    resolveUserId: () => USER_ID,
  });
  await app.ready();
  return {
    app,
    deliveryPlanRepository,
    issueIntakeRepository,
    setRole: (nextRole) => {
      role = nextRole;
    },
  };
}

describe('delivery plan routes', () => {
  let harness: RouteHarness;

  beforeEach(async () => {
    harness = await createRouteHarness();
  });

  it('auto-dispatches plan creation and exposes an idempotent advance endpoint', async () => {
    const created = await harness.app.inject({
      method: 'POST',
      url: '/api/v1/delivery-plans',
      payload: {
        productId: PRODUCT_ID,
        requirementId: REQUIREMENT_ID,
        snapshotId: SNAPSHOT_ID,
        projectIds: [PROJECT_A],
        unlockMode: 'on_pr_attested',
      },
    });
    expect(created.statusCode).toBe(201);
    const body = created.json();
    expect(body.dispatchedItemIds).toHaveLength(1);
    expect(body.items[0].issueIntakeId).not.toBeNull();
    expect(body.errors).toEqual([]);

    const advanced = await harness.app.inject({
      method: 'POST',
      url: `/api/v1/delivery-plans/${body.plan.id}/advance`,
    });
    expect(advanced.statusCode).toBe(200);
    expect(advanced.json().dispatchedItemIds).toEqual([]);

    harness.setRole('reviewer');
    const forbidden = await harness.app.inject({
      method: 'POST',
      url: `/api/v1/delivery-plans/${body.plan.id}/advance`,
    });
    expect(forbidden.statusCode).toBe(403);
  });

  it('auto-dispatches a defect bugfix and links its product-requirement intake', async () => {
    const response = await harness.app.inject({
      method: 'POST',
      url: `/api/v1/requirements/${requirement.slug}/defects/${DEFECT_ID}/dispatch-bugfix`,
      payload: { projectId: PROJECT_B },
    });

    expect(response.statusCode).toBe(201);
    const body = response.json();
    expect(body.dispatchedItemIds).toHaveLength(1);
    expect(body.defect.status).toBe('in_progress');
    expect(body.defect.linkedIssueIntakeId).toBe(
      harness.issueIntakeRepository.rows[0]?.id,
    );
    expect(harness.issueIntakeRepository.rows[0]).toMatchObject({
      sourceKind: 'product_requirement',
      profile: 'bugfix',
      deliveryPlanItemId: body.items[0].id,
      metadata: { defectId: DEFECT_ID },
    });
  });
});
