import crypto from 'node:crypto';
import type { Pool } from 'pg';
import { withOrgTransaction } from './index.js';

export type DeliveryPlanUnlockMode = 'on_pr_merged' | 'on_pr_attested';
export type DeliveryPlanState =
  | 'draft'
  | 'running'
  | 'awaiting_merge'
  | 'completed'
  | 'partial_failed'
  | 'upstream_stale'
  | 'cancelled';

export type DeliveryPlanItemState =
  | 'pending_upstream'
  | 'spec_authoring'
  | 'spec_pr_open'
  | 'spec_ready'
  | 'impl_running'
  | 'pr_open'
  | 'merged'
  | 'failed'
  | 'upstream_stale'
  | 'cancelled';

export interface DeliveryPlan {
  orgId: string;
  id: string;
  productId: string;
  requirementId: string;
  snapshotId: string;
  snapshotSha: string;
  unlockMode: DeliveryPlanUnlockMode;
  state: DeliveryPlanState;
  initiatedByUserId: string;
  createdAt: string;
  updatedAt: string;
}

export interface DeliveryPlanItem {
  orgId: string;
  id: string;
  planId: string;
  projectId: string;
  repoRole: string;
  waveIndex: number;
  dependsOnItemIds: string[];
  pinnedUpstreamRefs: Array<Record<string, unknown>>;
  issueIntakeId: string | null;
  specId: string | null;
  implRunId: string | null;
  state: DeliveryPlanItemState;
  createdAt: string;
  updatedAt: string;
}

export interface CreateDeliveryPlanInput {
  orgId: string;
  productId: string;
  requirementId: string;
  snapshotId: string;
  snapshotSha: string;
  unlockMode?: DeliveryPlanUnlockMode;
  initiatedByUserId: string;
  items: Array<{
    projectId: string;
    repoRole: string;
    waveIndex: number;
    dependsOnProjectIds?: string[];
    issueIntakeId?: string | null;
    state?: DeliveryPlanItemState;
  }>;
}

export interface DeliveryPlanWithItems {
  plan: DeliveryPlan;
  items: DeliveryPlanItem[];
}

export interface DeliveryPlanRepository {
  createPlan(input: CreateDeliveryPlanInput): Promise<DeliveryPlanWithItems>;
  listPlans(orgId: string, options?: { productId?: string; requirementId?: string }): Promise<DeliveryPlanWithItems[]>;
  getPlan(orgId: string, planId: string): Promise<DeliveryPlanWithItems | null>;
  markUpstreamStaleForRequirement(orgId: string, requirementId: string, latestSnapshotId: string): Promise<number>;
}

function mapPlan(row: Record<string, unknown>): DeliveryPlan {
  return {
    orgId: String(row.org_id),
    id: String(row.id),
    productId: String(row.product_id),
    requirementId: String(row.requirement_id),
    snapshotId: String(row.snapshot_id),
    snapshotSha: String(row.snapshot_sha),
    unlockMode: String(row.unlock_mode) as DeliveryPlanUnlockMode,
    state: String(row.state) as DeliveryPlanState,
    initiatedByUserId: String(row.initiated_by_user_id),
    createdAt: new Date(String(row.created_at)).toISOString(),
    updatedAt: new Date(String(row.updated_at)).toISOString(),
  };
}

function mapItem(row: Record<string, unknown>): DeliveryPlanItem {
  return {
    orgId: String(row.org_id),
    id: String(row.id),
    planId: String(row.plan_id),
    projectId: String(row.project_id),
    repoRole: String(row.repo_role),
    waveIndex: Number(row.wave_index),
    dependsOnItemIds: Array.isArray(row.depends_on_item_ids)
      ? row.depends_on_item_ids.map(String)
      : [],
    pinnedUpstreamRefs: Array.isArray(row.pinned_upstream_refs)
      ? (row.pinned_upstream_refs as Array<Record<string, unknown>>)
      : [],
    issueIntakeId: row.issue_intake_id ? String(row.issue_intake_id) : null,
    specId: row.spec_id ? String(row.spec_id) : null,
    implRunId: row.impl_run_id ? String(row.impl_run_id) : null,
    state: String(row.state) as DeliveryPlanItemState,
    createdAt: new Date(String(row.created_at)).toISOString(),
    updatedAt: new Date(String(row.updated_at)).toISOString(),
  };
}

export class PgDeliveryPlanRepository implements DeliveryPlanRepository {
  constructor(private readonly pool: Pool) {}

  async createPlan(input: CreateDeliveryPlanInput): Promise<DeliveryPlanWithItems> {
    return withOrgTransaction(this.pool, input.orgId, async (client) => {
      const planId = crypto.randomUUID();
      const planRes = await client.query(
        `INSERT INTO delivery_plans
           (org_id, id, product_id, requirement_id, snapshot_id, snapshot_sha, unlock_mode, state, initiated_by_user_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'running', $8)
         RETURNING *`,
        [
          input.orgId,
          planId,
          input.productId,
          input.requirementId,
          input.snapshotId,
          input.snapshotSha,
          input.unlockMode ?? 'on_pr_merged',
          input.initiatedByUserId,
        ],
      );
      const plan = mapPlan(planRes.rows[0] as Record<string, unknown>);
      const projectToItemId = new Map<string, string>();
      for (const item of input.items) {
        projectToItemId.set(item.projectId, crypto.randomUUID());
      }
      const items: DeliveryPlanItem[] = [];
      for (const item of input.items) {
        const itemId = projectToItemId.get(item.projectId)!;
        const dependsOnItemIds = (item.dependsOnProjectIds ?? [])
          .map((pid) => projectToItemId.get(pid))
          .filter((id): id is string => Boolean(id));
        const res = await client.query(
          `INSERT INTO delivery_plan_items
             (org_id, id, plan_id, project_id, repo_role, wave_index, depends_on_item_ids, issue_intake_id, state)
           VALUES ($1, $2, $3, $4, $5, $6, $7::uuid[], $8, $9)
           RETURNING *`,
          [
            input.orgId,
            itemId,
            planId,
            item.projectId,
            item.repoRole,
            item.waveIndex,
            dependsOnItemIds,
            item.issueIntakeId ?? null,
            item.state ?? (item.waveIndex === 1 ? 'spec_authoring' : 'pending_upstream'),
          ],
        );
        items.push(mapItem(res.rows[0] as Record<string, unknown>));
      }
      return { plan, items };
    });
  }

  async listPlans(
    orgId: string,
    options?: { productId?: string; requirementId?: string },
  ): Promise<DeliveryPlanWithItems[]> {
    return withOrgTransaction(this.pool, orgId, async (client) => {
      const clauses = ['org_id = $1'];
      const params: unknown[] = [orgId];
      if (options?.productId) {
        params.push(options.productId);
        clauses.push(`product_id = $${params.length}`);
      }
      if (options?.requirementId) {
        params.push(options.requirementId);
        clauses.push(`requirement_id = $${params.length}`);
      }
      const plansRes = await client.query(
        `SELECT * FROM delivery_plans WHERE ${clauses.join(' AND ')} ORDER BY created_at DESC`,
        params,
      );
      const results: DeliveryPlanWithItems[] = [];
      for (const row of plansRes.rows) {
        const plan = mapPlan(row as Record<string, unknown>);
        const itemsRes = await client.query(
          `SELECT * FROM delivery_plan_items WHERE org_id = $1 AND plan_id = $2 ORDER BY wave_index ASC, project_id ASC`,
          [orgId, plan.id],
        );
        results.push({
          plan,
          items: itemsRes.rows.map((r) => mapItem(r as Record<string, unknown>)),
        });
      }
      return results;
    });
  }

  async getPlan(orgId: string, planId: string): Promise<DeliveryPlanWithItems | null> {
    return withOrgTransaction(this.pool, orgId, async (client) => {
      const planRes = await client.query(
        `SELECT * FROM delivery_plans WHERE org_id = $1 AND id = $2`,
        [orgId, planId],
      );
      if (planRes.rowCount === 0) return null;
      const plan = mapPlan(planRes.rows[0] as Record<string, unknown>);
      const itemsRes = await client.query(
        `SELECT * FROM delivery_plan_items WHERE org_id = $1 AND plan_id = $2 ORDER BY wave_index ASC, project_id ASC`,
        [orgId, plan.id],
      );
      return {
        plan,
        items: itemsRes.rows.map((r) => mapItem(r as Record<string, unknown>)),
      };
    });
  }

  async markUpstreamStaleForRequirement(
    orgId: string,
    requirementId: string,
    latestSnapshotId: string,
  ): Promise<number> {
    return withOrgTransaction(this.pool, orgId, async (client) => {
      const res = await client.query(
        `UPDATE delivery_plans
         SET state = 'upstream_stale', updated_at = now()
         WHERE org_id = $1 AND requirement_id = $2 AND snapshot_id <> $3
           AND state IN ('draft', 'running', 'awaiting_merge')`,
        [orgId, requirementId, latestSnapshotId],
      );
      return res.rowCount ?? 0;
    });
  }
}

export class InMemoryDeliveryPlanRepository implements DeliveryPlanRepository {
  private readonly plans = new Map<string, DeliveryPlan>();
  private readonly items = new Map<string, DeliveryPlanItem[]>();

  async createPlan(input: CreateDeliveryPlanInput): Promise<DeliveryPlanWithItems> {
    const now = new Date().toISOString();
    const id = crypto.randomUUID();
    const plan: DeliveryPlan = {
      orgId: input.orgId,
      id,
      productId: input.productId,
      requirementId: input.requirementId,
      snapshotId: input.snapshotId,
      snapshotSha: input.snapshotSha,
      unlockMode: input.unlockMode ?? 'on_pr_merged',
      state: 'running',
      initiatedByUserId: input.initiatedByUserId,
      createdAt: now,
      updatedAt: now,
    };
    const projectToItemId = new Map<string, string>();
    for (const item of input.items) {
      projectToItemId.set(item.projectId, crypto.randomUUID());
    }
    const createdItems: DeliveryPlanItem[] = input.items.map((item) => ({
      orgId: input.orgId,
      id: projectToItemId.get(item.projectId)!,
      planId: id,
      projectId: item.projectId,
      repoRole: item.repoRole,
      waveIndex: item.waveIndex,
      dependsOnItemIds: (item.dependsOnProjectIds ?? [])
        .map((pid) => projectToItemId.get(pid))
        .filter((x): x is string => Boolean(x)),
      pinnedUpstreamRefs: [],
      issueIntakeId: item.issueIntakeId ?? null,
      specId: null,
      implRunId: null,
      state: item.state ?? (item.waveIndex === 1 ? 'spec_authoring' : 'pending_upstream'),
      createdAt: now,
      updatedAt: now,
    }));
    this.plans.set(`${input.orgId}:${id}`, plan);
    this.items.set(`${input.orgId}:${id}`, createdItems);
    return { plan: { ...plan }, items: createdItems.map((i) => ({ ...i })) };
  }

  async listPlans(
    orgId: string,
    options?: { productId?: string; requirementId?: string },
  ): Promise<DeliveryPlanWithItems[]> {
    return [...this.plans.values()]
      .filter((p) => p.orgId === orgId)
      .filter((p) => !options?.productId || p.productId === options.productId)
      .filter((p) => !options?.requirementId || p.requirementId === options.requirementId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((plan) => ({
        plan: { ...plan },
        items: (this.items.get(`${orgId}:${plan.id}`) ?? []).map((i) => ({ ...i })),
      }));
  }

  async getPlan(orgId: string, planId: string): Promise<DeliveryPlanWithItems | null> {
    const plan = this.plans.get(`${orgId}:${planId}`);
    if (!plan) return null;
    return {
      plan: { ...plan },
      items: (this.items.get(`${orgId}:${planId}`) ?? []).map((i) => ({ ...i })),
    };
  }

  async markUpstreamStaleForRequirement(
    orgId: string,
    requirementId: string,
    latestSnapshotId: string,
  ): Promise<number> {
    let count = 0;
    for (const plan of this.plans.values()) {
      if (
        plan.orgId === orgId &&
        plan.requirementId === requirementId &&
        plan.snapshotId !== latestSnapshotId &&
        (plan.state === 'draft' || plan.state === 'running' || plan.state === 'awaiting_merge')
      ) {
        plan.state = 'upstream_stale';
        plan.updatedAt = new Date().toISOString();
        count += 1;
      }
    }
    return count;
  }
}
