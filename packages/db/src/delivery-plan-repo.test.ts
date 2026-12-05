import type { Pool, PoolClient } from 'pg';
import { describe, expect, it } from 'vitest';
import {
  InMemoryDeliveryPlanRepository,
  PgDeliveryPlanRepository,
  type CreateDeliveryPlanInput,
} from './delivery-plan-repo.js';

const ORG_ID = '00000000-0000-4000-8000-000000000001';
const PRODUCT_ID = '00000000-0000-4000-8000-000000000002';
const REQUIREMENT_ID = '00000000-0000-4000-8000-000000000003';
const SNAPSHOT_ID = '00000000-0000-4000-8000-000000000004';
const USER_ID = '00000000-0000-4000-8000-000000000005';
const UPSTREAM_PROJECT_ID = '00000000-0000-4000-8000-000000000006';
const DOWNSTREAM_PROJECT_ID = '00000000-0000-4000-8000-000000000007';

function createInput(): CreateDeliveryPlanInput {
  return {
    orgId: ORG_ID,
    productId: PRODUCT_ID,
    requirementId: REQUIREMENT_ID,
    snapshotId: SNAPSHOT_ID,
    snapshotSha: 'a'.repeat(64),
    unlockMode: 'on_pr_merged',
    initiatedByUserId: USER_ID,
    items: [
      {
        projectId: UPSTREAM_PROJECT_ID,
        repoRole: 'api-contract',
        waveIndex: 1,
      },
      {
        projectId: DOWNSTREAM_PROJECT_ID,
        repoRole: 'backend',
        waveIndex: 2,
        dependsOnProjectIds: [UPSTREAM_PROJECT_ID],
      },
    ],
  };
}

function normalizeSql(sql: string): string {
  return sql.replace(/\s+/g, ' ').trim().toLowerCase();
}

function queryResult(rows: Record<string, unknown>[] = []): {
  rows: Record<string, unknown>[];
  rowCount: number;
} {
  return { rows, rowCount: rows.length };
}

function createTestPool(
  handler: (sql: string, params: readonly unknown[]) => ReturnType<typeof queryResult>,
): {
  pool: Pool;
  queries: Array<{ sql: string; params: readonly unknown[] }>;
} {
  const queries: Array<{ sql: string; params: readonly unknown[] }> = [];
  const query = async (
    sql: unknown,
    params: unknown[] = [],
  ): Promise<ReturnType<typeof queryResult>> => {
    const normalized = normalizeSql(String(sql));
    queries.push({ sql: normalized, params });
    if (
      normalized === 'begin' ||
      normalized === 'commit' ||
      normalized === 'rollback' ||
      normalized.startsWith('select set_config(')
    ) {
      return queryResult();
    }
    return handler(normalized, params);
  };
  const client = {
    query,
    release: () => undefined,
  } as unknown as PoolClient;
  const pool = {
    connect: async () => client,
  } as unknown as Pool;
  return { pool, queries };
}

describe('InMemoryDeliveryPlanRepository', () => {
  it('creates wave-linked items and applies idempotent lifecycle updates', async () => {
    const repository = new InMemoryDeliveryPlanRepository();
    const created = await repository.createPlan(createInput());
    const upstream = created.items.find((item) => item.repoRole === 'api-contract')!;
    const downstream = created.items.find((item) => item.repoRole === 'backend')!;

    expect(upstream.state).toBe('spec_authoring');
    expect(downstream.state).toBe('pending_upstream');
    expect(downstream.dependsOnItemIds).toEqual([upstream.id]);

    const intakeId = '00000000-0000-4000-8000-000000000010';
    const runId = '00000000-0000-4000-8000-000000000011';
    const updated = await repository.updatePlanItem({
      orgId: ORG_ID,
      itemId: upstream.id,
      state: 'pr_open',
      issueIntakeId: intakeId,
      implRunId: runId,
      pinnedUpstreamRefs: [{ upstreamItemId: 'existing', headSha: 'b'.repeat(40) }],
    });

    expect(updated).toMatchObject({
      state: 'pr_open',
      issueIntakeId: intakeId,
      implRunId: runId,
    });
    expect(await repository.findItemsByRunId(ORG_ID, runId)).toEqual([updated]);
    expect(await repository.findItemsByIssueIntakeId(ORG_ID, intakeId)).toEqual([updated]);

    const plan = await repository.updatePlanState(ORG_ID, created.plan.id, 'awaiting_merge');
    expect(plan?.state).toBe('awaiting_merge');
    expect(await repository.getPlan(ORG_ID, created.plan.id)).toMatchObject({
      plan: { state: 'awaiting_merge' },
    });
    expect(
      await repository.updatePlanItem({
        orgId: ORG_ID,
        itemId: 'missing',
        state: 'failed',
      }),
    ).toBeNull();
  });

  it('marks only non-latest active requirement plans as upstream stale', async () => {
    const repository = new InMemoryDeliveryPlanRepository();
    const current = await repository.createPlan(createInput());
    const stale = await repository.createPlan({
      ...createInput(),
      snapshotId: '00000000-0000-4000-8000-000000000020',
      snapshotSha: 'b'.repeat(64),
    });

    expect(
      await repository.markUpstreamStaleForRequirement(
        ORG_ID,
        REQUIREMENT_ID,
        current.plan.snapshotId,
      ),
    ).toBe(1);
    expect((await repository.getPlan(ORG_ID, current.plan.id))?.plan.state).toBe('running');
    expect((await repository.getPlan(ORG_ID, stale.plan.id))?.plan.state).toBe('upstream_stale');
  });
});

describe('PgDeliveryPlanRepository', () => {
  it('batch-loads listPlans items and updates only requested item fields', async () => {
    const planId = '00000000-0000-4000-8000-000000000030';
    const itemId = '00000000-0000-4000-8000-000000000031';
    const planRow = {
      org_id: ORG_ID,
      id: planId,
      product_id: PRODUCT_ID,
      requirement_id: REQUIREMENT_ID,
      snapshot_id: SNAPSHOT_ID,
      snapshot_sha: 'a'.repeat(64),
      unlock_mode: 'on_pr_attested',
      state: 'running',
      initiated_by_user_id: USER_ID,
      created_at: '2026-12-01T00:00:00.000Z',
      updated_at: '2026-12-01T00:00:00.000Z',
    };
    const itemRow = {
      org_id: ORG_ID,
      id: itemId,
      plan_id: planId,
      project_id: UPSTREAM_PROJECT_ID,
      repo_role: 'backend',
      wave_index: 1,
      depends_on_item_ids: [],
      pinned_upstream_refs: [],
      issue_intake_id: null,
      spec_id: null,
      impl_run_id: null,
      state: 'spec_authoring',
      created_at: '2026-12-01T00:00:00.000Z',
      updated_at: '2026-12-01T00:00:00.000Z',
    };
    const { pool, queries } = createTestPool((sql) => {
      if (sql.startsWith('select * from delivery_plans')) return queryResult([planRow]);
      if (sql.startsWith('select * from delivery_plan_items')) return queryResult([itemRow]);
      if (sql.startsWith('update delivery_plan_items')) {
        return queryResult([{ ...itemRow, state: 'failed', impl_run_id: 'run-1' }]);
      }
      throw new Error(`Unexpected query: ${sql}`);
    });
    const repository = new PgDeliveryPlanRepository(pool);

    const plans = await repository.listPlans(ORG_ID);
    expect(plans).toHaveLength(1);
    expect(plans[0]?.items).toHaveLength(1);
    expect(
      queries.filter((query) => query.sql.startsWith('select * from delivery_plan_items')),
    ).toHaveLength(1);

    const updated = await repository.updatePlanItem({
      orgId: ORG_ID,
      itemId,
      state: 'failed',
      implRunId: 'run-1',
    });
    expect(updated).toMatchObject({ state: 'failed', implRunId: 'run-1' });
    const updateQuery = queries.find((query) =>
      query.sql.startsWith('update delivery_plan_items'),
    );
    expect(updateQuery?.sql).toContain('state = $3');
    expect(updateQuery?.sql).toContain('impl_run_id = $4');
    expect(updateQuery?.sql).not.toContain('issue_intake_id');
    expect(updateQuery?.sql).not.toContain('pinned_upstream_refs');
  });
});
