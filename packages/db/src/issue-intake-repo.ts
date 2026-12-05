import type { Pool, PoolClient } from 'pg';
import { withOrgTransaction } from './index.js';

export type IssueIntakeSourceKind =
  | 'forge_issue'
  | 'jira'
  | 'linear'
  | 'product_requirement';
export type IssueIntakeProfile = 'bugfix' | 'feature';
export type IssueIntakePhase =
  | 'triage_queued'
  | 'investigating'
  | 'awaiting_clarification'
  | 'spec_authoring'
  | 'spec_pr_open'
  | 'superseding'
  | 'spec_merged'
  | 'impl_dispatched'
  | 'closed';

export interface IssueIntakeRow {
  orgId: string;
  id: string;
  projectId: string;
  sourceKind: IssueIntakeSourceKind;
  externalIssueId: string;
  issueNumber: string;
  issueUrl: string | null;
  title: string;
  reservedChangeKey: string;
  profile: IssueIntakeProfile;
  phase: IssueIntakePhase;
  triageCommentId: string | null;
  latestIssueSnapshotSha: string | null;
  clarificationsLeft: number;
  autoImplRequested: boolean;
  deliveryPlanItemId?: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface UpsertIssueIntakeInput {
  orgId: string;
  id: string;
  projectId: string;
  sourceKind: IssueIntakeSourceKind;
  externalIssueId: string;
  issueNumber: string;
  issueUrl?: string | null;
  title: string;
  reservedChangeKey: string;
  profile?: IssueIntakeProfile;
  phase?: IssueIntakePhase;
  triageCommentId?: string | null;
  latestIssueSnapshotSha?: string | null;
  clarificationsLeft?: number;
  autoImplRequested?: boolean;
  deliveryPlanItemId?: string | null;
  metadata?: Record<string, unknown>;
}

export interface IssueIntakeTriageStateUpdate {
  orgId: string;
  intakeId: string;
  triageCommentId?: string | null;
  latestIssueSnapshotSha?: string | null;
  clarificationsLeft?: number;
  autoImplRequested?: boolean;
  metadata?: Record<string, unknown>;
}

export interface TransitionIssueIntakePhaseInput {
  orgId: string;
  intakeId: string;
  expectedPhase: IssueIntakePhase;
  nextPhase: IssueIntakePhase;
}

export interface ReserveIssueIntakeChangeKeyInput {
  orgId: string;
  intakeId: string;
  changeKey: string;
}

function mapIssueIntakeRow(orgId: string, row: Record<string, unknown>): IssueIntakeRow {
  return {
    orgId,
    id: String(row.id),
    projectId: String(row.project_id),
    sourceKind: row.source_kind as IssueIntakeSourceKind,
    externalIssueId: String(row.external_issue_id),
    issueNumber: String(row.issue_number),
    issueUrl: row.issue_url ? String(row.issue_url) : null,
    title: String(row.title),
    reservedChangeKey: String(row.reserved_change_key),
    profile: row.profile as IssueIntakeProfile,
    phase: row.phase as IssueIntakePhase,
    triageCommentId: row.triage_comment_id ? String(row.triage_comment_id) : null,
    latestIssueSnapshotSha: row.latest_issue_snapshot_sha
      ? String(row.latest_issue_snapshot_sha)
      : null,
    clarificationsLeft: Number(row.clarifications_left),
    autoImplRequested: Boolean(row.auto_impl_requested),
    deliveryPlanItemId: row.delivery_plan_item_id
      ? String(row.delivery_plan_item_id)
      : null,
    metadata: (row.metadata as Record<string, unknown>) ?? {},
    createdAt: new Date(String(row.created_at)).toISOString(),
    updatedAt: new Date(String(row.updated_at)).toISOString(),
  };
}

function requireIssueIntakeRow(orgId: string, row: Record<string, unknown> | undefined): IssueIntakeRow {
  if (!row) {
    throw new Error(`Issue intake was not updated in organization ${orgId}`);
  }
  return mapIssueIntakeRow(orgId, row);
}

export class PgIssueIntakeRepository {
  constructor(private readonly pool: Pool) {}

  async upsertIntake(input: UpsertIssueIntakeInput): Promise<IssueIntakeRow> {
    return withOrgTransaction(this.pool, input.orgId, async (client) => {
      const result = await client.query<Record<string, unknown>>(
        `INSERT INTO issue_intakes (
           org_id,
           id,
           project_id,
           source_kind,
           external_issue_id,
           issue_number,
           issue_url,
           title,
           reserved_change_key,
           profile,
           phase,
           triage_comment_id,
           latest_issue_snapshot_sha,
           clarifications_left,
           auto_impl_requested,
           delivery_plan_item_id,
           metadata
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
         ON CONFLICT (org_id, project_id, source_kind, external_issue_id)
         DO UPDATE SET
           issue_number = EXCLUDED.issue_number,
           issue_url = EXCLUDED.issue_url,
           title = EXCLUDED.title,
           delivery_plan_item_id = CASE
             WHEN EXCLUDED.delivery_plan_item_id IS NOT NULL
               THEN EXCLUDED.delivery_plan_item_id
             ELSE issue_intakes.delivery_plan_item_id
           END,
           metadata = EXCLUDED.metadata,
           updated_at = now()
         RETURNING *`,
        [
          input.orgId,
          input.id,
          input.projectId,
          input.sourceKind,
          input.externalIssueId,
          input.issueNumber,
          input.issueUrl ?? null,
          input.title,
          input.reservedChangeKey,
          input.profile ?? 'bugfix',
          input.phase ?? 'triage_queued',
          input.triageCommentId ?? null,
          input.latestIssueSnapshotSha ?? null,
          input.clarificationsLeft ?? 2,
          input.autoImplRequested ?? false,
          input.deliveryPlanItemId ?? null,
          JSON.stringify(input.metadata ?? {}),
        ],
      );
      return requireIssueIntakeRow(input.orgId, result.rows[0]);
    });
  }

  async getIntake(orgId: string, intakeId: string): Promise<IssueIntakeRow | null> {
    return withOrgTransaction(this.pool, orgId, async (client) => {
      const result = await this.selectIntake(client, orgId, intakeId);
      return result ? mapIssueIntakeRow(orgId, result) : null;
    });
  }

  async findByExternalIssue(
    orgId: string,
    projectId: string,
    sourceKind: IssueIntakeSourceKind,
    externalIssueId: string,
  ): Promise<IssueIntakeRow | null> {
    return withOrgTransaction(this.pool, orgId, async (client) => {
      const result = await client.query<Record<string, unknown>>(
        `SELECT * FROM issue_intakes
         WHERE org_id = $1
           AND project_id = $2
           AND source_kind = $3
           AND external_issue_id = $4`,
        [orgId, projectId, sourceKind, externalIssueId],
      );
      const row = result.rows[0];
      return row ? mapIssueIntakeRow(orgId, row) : null;
    });
  }

  async listProjectIntakes(orgId: string, projectId: string): Promise<IssueIntakeRow[]> {
    return withOrgTransaction(this.pool, orgId, async (client) => {
      const result = await client.query<Record<string, unknown>>(
        `SELECT * FROM issue_intakes
         WHERE org_id = $1 AND project_id = $2
         ORDER BY created_at DESC, id ASC`,
        [orgId, projectId],
      );
      return result.rows.map((row) => mapIssueIntakeRow(orgId, row));
    });
  }

  async transitionPhase(input: TransitionIssueIntakePhaseInput): Promise<IssueIntakeRow | null> {
    return withOrgTransaction(this.pool, input.orgId, async (client) => {
      const result = await client.query<Record<string, unknown>>(
        `UPDATE issue_intakes
         SET phase = $4, updated_at = now()
         WHERE org_id = $1
           AND id = $2
           AND phase = $3
         RETURNING *`,
        [input.orgId, input.intakeId, input.expectedPhase, input.nextPhase],
      );
      const row = result.rows[0];
      return row ? mapIssueIntakeRow(input.orgId, row) : null;
    });
  }

  async updateTriageState(input: IssueIntakeTriageStateUpdate): Promise<IssueIntakeRow | null> {
    const assignments = ['updated_at = now()'];
    const params: unknown[] = [input.orgId, input.intakeId];

    const addAssignment = (column: string, value: unknown): void => {
      params.push(value);
      assignments.push(`${column} = $${params.length}`);
    };

    if ('triageCommentId' in input) {
      addAssignment('triage_comment_id', input.triageCommentId ?? null);
    }
    if ('latestIssueSnapshotSha' in input) {
      addAssignment('latest_issue_snapshot_sha', input.latestIssueSnapshotSha ?? null);
    }
    if ('clarificationsLeft' in input) {
      addAssignment('clarifications_left', input.clarificationsLeft ?? 2);
    }
    if ('autoImplRequested' in input) {
      addAssignment('auto_impl_requested', input.autoImplRequested ?? false);
    }
    if ('metadata' in input) {
      addAssignment('metadata', JSON.stringify(input.metadata ?? {}));
    }

    return withOrgTransaction(this.pool, input.orgId, async (client) => {
      const result = await client.query<Record<string, unknown>>(
        `UPDATE issue_intakes
         SET ${assignments.join(', ')}
         WHERE org_id = $1 AND id = $2
         RETURNING *`,
        params,
      );
      const row = result.rows[0];
      return row ? mapIssueIntakeRow(input.orgId, row) : null;
    });
  }

  async reserveChangeKey(input: ReserveIssueIntakeChangeKeyInput): Promise<IssueIntakeRow | null> {
    return withOrgTransaction(this.pool, input.orgId, async (client) => {
      const result = await client.query<Record<string, unknown>>(
        `UPDATE issue_intakes
         SET reserved_change_key = $3, updated_at = now()
         WHERE org_id = $1
           AND id = $2
           AND phase <> 'closed'
         RETURNING *`,
        [input.orgId, input.intakeId, input.changeKey],
      );
      const row = result.rows[0];
      return row ? mapIssueIntakeRow(input.orgId, row) : null;
    });
  }

  private async selectIntake(
    client: PoolClient,
    orgId: string,
    intakeId: string,
  ): Promise<Record<string, unknown> | undefined> {
    const result = await client.query<Record<string, unknown>>(
      `SELECT * FROM issue_intakes WHERE org_id = $1 AND id = $2`,
      [orgId, intakeId],
    );
    return result.rows[0];
  }
}
