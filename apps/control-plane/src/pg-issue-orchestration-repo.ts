import type { Pool } from 'pg';
import {
  PgOrchestrationRepository,
  withOrgTransaction,
  type RunRow,
  type TaskEdgeRow,
  type TaskRow,
} from '@aidevos-open/db';

export class PgIssueOrchestrationRepository extends PgOrchestrationRepository {
  constructor(private readonly issuePool: Pool) {
    super(issuePool);
  }

  override async createRunWithGraph(
    orgId: string,
    run: RunRow,
    tasks: TaskRow[],
    edges: TaskEdgeRow[],
  ): Promise<{ created: boolean; run: RunRow }> {
    return withOrgTransaction(this.issuePool, orgId, async (client) => {
      const existing = await client.query<Record<string, unknown>>(
        `SELECT * FROM runs WHERE org_id = $1 AND project_id = $2 AND request_key = $3`,
        [orgId, run.projectId, run.requestKey],
      );
      if (existing.rows[0]) {
        if (String(existing.rows[0].input_sha) !== run.inputSha) {
          throw Object.assign(new Error('request_key already exists with different input_sha'), {
            statusCode: 409,
            code: 'REQUEST_KEY_CONFLICT',
          });
        }
        return { created: false, run: this.mapRun(orgId, existing.rows[0]) };
      }

      const runKind = run.policySnapshot.runKind === 'spec_authoring'
        ? 'spec_authoring'
        : 'implementation';
      const issueIntakeId = typeof run.policySnapshot.issueIntakeId === 'string'
        ? run.policySnapshot.issueIntakeId
        : null;
      if (runKind === 'spec_authoring' && !issueIntakeId) {
        throw new Error('spec_authoring run requires issueIntakeId');
      }

      await client.query(
        `INSERT INTO runs (
           org_id, id, project_id, spec_id, template_id, request_key, input_sha,
           target_ref, source_ref, base_sha, head_sha, diff_sha, generation, state,
           policy_snapshot, rework_left, deadline_at, run_kind, issue_intake_id
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
        [
          run.orgId,
          run.id,
          run.projectId,
          runKind === 'spec_authoring' ? null : run.specId,
          run.templateId,
          run.requestKey,
          run.inputSha,
          run.targetRef,
          run.sourceRef ?? null,
          run.baseSha,
          run.headSha,
          run.diffSha ?? null,
          run.generation,
          run.state,
          JSON.stringify(run.policySnapshot),
          run.reworkLeft,
          run.deadlineAt,
          runKind,
          issueIntakeId,
        ],
      );

      for (const task of tasks) {
        await client.query(
          `INSERT INTO tasks (
             org_id, run_id, id, node_key, generation, kind, state, input, output,
             failure_code, available_at, lease_epoch, lease_owner, lease_until,
             attempt_no, max_attempts
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
          [
            task.orgId,
            task.runId,
            task.id,
            task.nodeKey,
            task.generation,
            task.kind,
            task.state,
            JSON.stringify(task.input),
            task.output ? JSON.stringify(task.output) : null,
            task.failureCode,
            task.availableAt,
            task.leaseEpoch,
            task.leaseOwner,
            task.leaseUntil,
            task.attemptNo,
            task.maxAttempts,
          ],
        );
      }

      for (const edge of edges) {
        await client.query(
          `INSERT INTO task_edges (org_id, run_id, from_task, to_task, kind, max_loops, loops_used)
           VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [edge.orgId, edge.runId, edge.fromTask, edge.toTask, edge.kind, edge.maxLoops, edge.loopsUsed],
        );
      }

      return { created: true, run };
    });
  }

  private mapRun(orgId: string, row: Record<string, unknown>): RunRow {
    return {
      orgId,
      id: String(row.id),
      projectId: String(row.project_id),
      specId: row.spec_id ? String(row.spec_id) : '',
      templateId: String(row.template_id),
      requestKey: String(row.request_key),
      inputSha: String(row.input_sha),
      targetRef: String(row.target_ref),
      sourceRef: row.source_ref ? String(row.source_ref) : null,
      baseSha: String(row.base_sha),
      headSha: row.head_sha ? String(row.head_sha) : null,
      diffSha: row.diff_sha ? String(row.diff_sha) : null,
      generation: Number(row.generation),
      state: row.state as RunRow['state'],
      policySnapshot: (row.policy_snapshot as Record<string, unknown>) ?? {},
      reworkLeft: Number(row.rework_left),
      deadlineAt: new Date(String(row.deadline_at)).toISOString(),
      createdAt: new Date(String(row.created_at)).toISOString(),
    };
  }
}
