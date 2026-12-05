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
  initiatedByUserId: string | null;
  initiatedBySubject?: string | null;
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
  specRunId: string | null;
  publishedHeadSha: string | null;
  publishedReviewUrl: string | null;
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
  initiatedByUserId: string | null;
  initiatedBySubject?: string | null;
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

export interface UpdateDeliveryPlanItemInput {
  orgId: string;
  itemId: string;
  state?: DeliveryPlanItemState;
  issueIntakeId?: string | null;
  specId?: string | null;
  implRunId?: string | null;
  specRunId?: string | null;
  publishedHeadSha?: string | null;
  publishedReviewUrl?: string | null;
  pinnedUpstreamRefs?: Array<Record<string, unknown>>;
}

export interface DeliveryPlanRepository {
  createPlan(input: CreateDeliveryPlanInput): Promise<DeliveryPlanWithItems>;
  listPlans(orgId: string, options?: { productId?: string; requirementId?: string }): Promise<DeliveryPlanWithItems[]>;
  getPlan(orgId: string, planId: string): Promise<DeliveryPlanWithItems | null>;
  updatePlanItem(input: UpdateDeliveryPlanItemInput): Promise<DeliveryPlanItem | null>;
  updatePlanState(
    orgId: string,
    planId: string,
    state: DeliveryPlanState,
  ): Promise<DeliveryPlan | null>;
  findItemsByRunId(orgId: string, runId: string): Promise<DeliveryPlanItem[]>;
  findItemsByIssueIntakeId(
    orgId: string,
    issueIntakeId: string,
  ): Promise<DeliveryPlanItem[]>;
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
    initiatedByUserId: row.initiated_by_user_id ? String(row.initiated_by_user_id) : null,
    initiatedBySubject: row.initiated_by_subject ? String(row.initiated_by_subject) : null,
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
    specRunId: row.spec_run_id ? String(row.spec_run_id) : null,
    publishedHeadSha: row.published_head_sha ? String(row.published_head_sha) : null,
    publishedReviewUrl: row.published_review_url ? String(row.published_review_url) : null,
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
           (org_id, id, product_id, requirement_id, snapshot_id, snapshot_sha, unlock_mode, state, initiated_by_user_id, initiated_by_subject)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'running', $8, $9)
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
          input.initiatedBySubject ?? null,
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
      const planIds = plansRes.rows.map((row) => String((row as Record<string, unknown>).id));
      const itemsByPlanId = new Map<string, DeliveryPlanItem[]>();
      if (planIds.length > 0) {
        const itemsRes = await client.query(
          `SELECT * FROM delivery_plan_items
           WHERE org_id = $1 AND plan_id = ANY($2::uuid[])
           ORDER BY wave_index ASC, project_id ASC`,
          [orgId, planIds],
        );
        for (const row of itemsRes.rows) {
          const item = mapItem(row as Record<string, unknown>);
          const items = itemsByPlanId.get(item.planId) ?? [];
          items.push(item);
          itemsByPlanId.set(item.planId, items);
        }
      }
      const results: DeliveryPlanWithItems[] = [];
      for (const row of plansRes.rows) {
        const plan = mapPlan(row as Record<string, unknown>);
        results.push({
          plan,
          items: itemsByPlanId.get(plan.id) ?? [],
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

  async updatePlanItem(
    input: UpdateDeliveryPlanItemInput,
  ): Promise<DeliveryPlanItem | null> {
    const assignments = ['updated_at = now()'];
    const params: unknown[] = [input.orgId, input.itemId];
    const addAssignment = (column: string, value: unknown): void => {
      params.push(value);
      assignments.push(`${column} = $${params.length}`);
    };

    if (input.state !== undefined) addAssignment('state', input.state);
    if ('issueIntakeId' in input) {
      addAssignment('issue_intake_id', input.issueIntakeId ?? null);
    }
    if ('specId' in input) addAssignment('spec_id', input.specId ?? null);
    if ('implRunId' in input) addAssignment('impl_run_id', input.implRunId ?? null);
    if ('specRunId' in input) addAssignment('spec_run_id', input.specRunId ?? null);
    if ('publishedHeadSha' in input) addAssignment('published_head_sha', input.publishedHeadSha ?? null);
    if ('publishedReviewUrl' in input) addAssignment('published_review_url', input.publishedReviewUrl ?? null);
    if ('pinnedUpstreamRefs' in input) {
      addAssignment('pinned_upstream_refs', JSON.stringify(input.pinnedUpstreamRefs ?? []));
    }

    return withOrgTransaction(this.pool, input.orgId, async (client) => {
      const result = await client.query<Record<string, unknown>>(
        `UPDATE delivery_plan_items
         SET ${assignments.join(', ')}
         WHERE org_id = $1 AND id = $2
         RETURNING *`,
        params,
      );
      const row = result.rows[0];
      return row ? mapItem(row) : null;
    });
  }

  async updatePlanState(
    orgId: string,
    planId: string,
    state: DeliveryPlanState,
  ): Promise<DeliveryPlan | null> {
    return withOrgTransaction(this.pool, orgId, async (client) => {
      const result = await client.query<Record<string, unknown>>(
        `UPDATE delivery_plans
         SET state = $3, updated_at = now()
         WHERE org_id = $1 AND id = $2
         RETURNING *`,
        [orgId, planId, state],
      );
      const row = result.rows[0];
      return row ? mapPlan(row) : null;
    });
  }

  async findItemsByRunId(orgId: string, runId: string): Promise<DeliveryPlanItem[]> {
    return withOrgTransaction(this.pool, orgId, async (client) => {
      const result = await client.query<Record<string, unknown>>(
        `SELECT * FROM delivery_plan_items
         WHERE org_id = $1 AND (spec_run_id = $2 OR impl_run_id = $2)
         ORDER BY wave_index ASC, project_id ASC`,
        [orgId, runId],
      );
      return result.rows.map(mapItem);
    });
  }

  async findItemsByIssueIntakeId(
    orgId: string,
    issueIntakeId: string,
  ): Promise<DeliveryPlanItem[]> {
    return withOrgTransaction(this.pool, orgId, async (client) => {
      const result = await client.query<Record<string, unknown>>(
        `SELECT * FROM delivery_plan_items
         WHERE org_id = $1 AND issue_intake_id = $2
         ORDER BY wave_index ASC, project_id ASC`,
        [orgId, issueIntakeId],
      );
      return result.rows.map(mapItem);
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
      initiatedBySubject: input.initiatedBySubject ?? null,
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
      specRunId: null,
      publishedHeadSha: null,
      publishedReviewUrl: null,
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

  async updatePlanItem(
    input: UpdateDeliveryPlanItemInput,
  ): Promise<DeliveryPlanItem | null> {
    for (const [planKey, planItems] of this.items.entries()) {
      if (!planKey.startsWith(`${input.orgId}:`)) continue;
      const index = planItems.findIndex((item) => item.id === input.itemId);
      if (index < 0) continue;
      const current = planItems[index]!;
      const updated: DeliveryPlanItem = {
        ...current,
        state: input.state ?? current.state,
        issueIntakeId: 'issueIntakeId' in input
          ? input.issueIntakeId ?? null
          : current.issueIntakeId,
        specId: 'specId' in input ? input.specId ?? null : current.specId,
        implRunId: 'implRunId' in input ? input.implRunId ?? null : current.implRunId,
        specRunId: 'specRunId' in input ? input.specRunId ?? null : current.specRunId,
        publishedHeadSha: 'publishedHeadSha' in input ? input.publishedHeadSha ?? null : current.publishedHeadSha,
        publishedReviewUrl: 'publishedReviewUrl' in input ? input.publishedReviewUrl ?? null : current.publishedReviewUrl,
        pinnedUpstreamRefs: 'pinnedUpstreamRefs' in input
          ? (input.pinnedUpstreamRefs ?? []).map((ref) => ({ ...ref }))
          : current.pinnedUpstreamRefs.map((ref) => ({ ...ref })),
        updatedAt: new Date().toISOString(),
      };
      planItems[index] = updated;
      return { ...updated, pinnedUpstreamRefs: updated.pinnedUpstreamRefs.map((ref) => ({ ...ref })) };
    }
    return null;
  }

  async updatePlanState(
    orgId: string,
    planId: string,
    state: DeliveryPlanState,
  ): Promise<DeliveryPlan | null> {
    const plan = this.plans.get(`${orgId}:${planId}`);
    if (!plan) return null;
    plan.state = state;
    plan.updatedAt = new Date().toISOString();
    return { ...plan };
  }

  async findItemsByRunId(orgId: string, runId: string): Promise<DeliveryPlanItem[]> {
    return [...this.items.values()]
      .flat()
      .filter((item) => item.orgId === orgId && (item.implRunId === runId || item.specRunId === runId))
      .sort((left, right) =>
        left.waveIndex - right.waveIndex || left.projectId.localeCompare(right.projectId),
      )
      .map((item) => ({ ...item }));
  }

  async findItemsByIssueIntakeId(
    orgId: string,
    issueIntakeId: string,
  ): Promise<DeliveryPlanItem[]> {
    return [...this.items.values()]
      .flat()
      .filter((item) => item.orgId === orgId && item.issueIntakeId === issueIntakeId)
      .sort((left, right) =>
        left.waveIndex - right.waveIndex || left.projectId.localeCompare(right.projectId),
      )
      .map((item) => ({ ...item }));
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
