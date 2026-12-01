import crypto from 'node:crypto';
import type { Pool } from 'pg';
import type {
  EdgeKind,
  RunState,
  TaskKind,
  TaskState,
  WorkflowDefinition,
} from '@aidevos-open/contracts';
import { withOrgTransaction } from './index.js';

export interface WorkflowTemplateRow {
  orgId: string;
  id: string;
  slug: string;
  version: number;
  definition: WorkflowDefinition;
  definitionSha: string;
}

export interface RunRow {
  orgId: string;
  id: string;
  projectId: string;
  specId: string;
  templateId: string;
  requestKey: string;
  inputSha: string;
  targetRef: string;
  baseSha: string;
  headSha: string | null;
  generation: number;
  state: RunState;
  policySnapshot: Record<string, unknown>;
  reworkLeft: number;
  deadlineAt: string;
  createdAt: string;
}

export interface TaskRow {
  orgId: string;
  runId: string;
  id: string;
  nodeKey: string;
  generation: number;
  kind: TaskKind;
  state: TaskState;
  input: Record<string, unknown>;
  failureCode: string | null;
  availableAt: string;
  leaseEpoch: number;
  leaseOwner: string | null;
  leaseUntil: string | null;
  attemptNo: number;
  maxAttempts: number;
}

export interface TaskEdgeRow {
  orgId: string;
  runId: string;
  fromTask: string;
  toTask: string;
  kind: EdgeKind;
  maxLoops: number;
  loopsUsed: number;
}

export interface QuotaPolicyRow {
  orgId: string;
  maxActiveTasks: number;
  maxQueuedRuns: number;
  maxRunSeconds: number;
  maxCpuMillis: number;
  maxMemoryMiB: number;
}

export interface ResourceLockRow {
  orgId: string;
  lockKey: string;
  runId: string;
  taskId: string;
  leaseEpoch: number;
  leaseUntil: string;
}

export interface PgClaimResult {
  task: TaskRow;
  run: RunRow;
}

/**
 * Production PostgreSQL persistence primitives for 002 DAG scheduler & lease fencing.
 * Uses strict org RLS via withOrgTransaction and FOR UPDATE SKIP LOCKED for safe multi-worker claiming.
 */
export class PgOrchestrationRepository {
  constructor(private readonly pool: Pool) {}

  async upsertOrgAndDefaultQuota(orgId: string, slug: string): Promise<void> {
    await this.pool.query(
      `INSERT INTO orgs (id, slug) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING`,
      [orgId, slug],
    );
    await withOrgTransaction(this.pool, orgId, async (client) => {
      await client.query(
        `INSERT INTO quota_policies (org_id, max_active_tasks, max_queued_runs, max_run_seconds, max_cpu_millis, max_memory_mib)
         VALUES ($1, 20, 200, 3600, 4000, 4096)
         ON CONFLICT (org_id) DO NOTHING`,
        [orgId],
      );
    });
  }

  async createRunWithGraph(
    orgId: string,
    run: RunRow,
    tasks: TaskRow[],
    edges: TaskEdgeRow[],
  ): Promise<{ created: boolean; run: RunRow }> {
    return withOrgTransaction(this.pool, orgId, async (client) => {
      const existing = await client.query<{ id: string; input_sha: string }>(
        `SELECT id, input_sha FROM runs WHERE org_id = $1 AND project_id = $2 AND request_key = $3`,
        [orgId, run.projectId, run.requestKey],
      );
      if (existing.rows[0]) {
        if (existing.rows[0].input_sha !== run.inputSha) {
          throw Object.assign(new Error('request_key already exists with different input_sha'), {
            statusCode: 409,
            code: 'REQUEST_KEY_CONFLICT',
          });
        }
        return { created: false, run: { ...run, id: existing.rows[0].id } };
      }

      await client.query(
        `INSERT INTO runs (
          org_id, id, project_id, spec_id, template_id, request_key, input_sha,
          target_ref, base_sha, head_sha, generation, state, policy_snapshot,
          rework_left, deadline_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
        [
          run.orgId,
          run.id,
          run.projectId,
          run.specId,
          run.templateId,
          run.requestKey,
          run.inputSha,
          run.targetRef,
          run.baseSha,
          run.headSha,
          run.generation,
          run.state,
          JSON.stringify(run.policySnapshot),
          run.reworkLeft,
          run.deadlineAt,
        ],
      );

      for (const t of tasks) {
        await client.query(
          `INSERT INTO tasks (
            org_id, run_id, id, node_key, generation, kind, state, input,
            failure_code, available_at, lease_epoch, lease_owner, lease_until,
            attempt_no, max_attempts
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
          [
            t.orgId,
            t.runId,
            t.id,
            t.nodeKey,
            t.generation,
            t.kind,
            t.state,
            JSON.stringify(t.input),
            t.failureCode,
            t.availableAt,
            t.leaseEpoch,
            t.leaseOwner,
            t.leaseUntil,
            t.attemptNo,
            t.maxAttempts,
          ],
        );
      }

      for (const e of edges) {
        await client.query(
          `INSERT INTO task_edges (org_id, run_id, from_task, to_task, kind, max_loops, loops_used)
           VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [e.orgId, e.runId, e.fromTask, e.toTask, e.kind, e.maxLoops, e.loopsUsed],
        );
      }

      return { created: true, run };
    });
  }

  async claimNextTask(
    orgId: string,
    workerId: string,
    leaseSeconds = 60,
  ): Promise<PgClaimResult | null> {
    return withOrgTransaction(this.pool, orgId, async (client) => {
      const quotaRes = await client.query<{ max_active_tasks: number }>(
        `SELECT max_active_tasks FROM quota_policies WHERE org_id = $1`,
        [orgId],
      );
      const maxActive = quotaRes.rows[0]?.max_active_tasks ?? 10;

      const activeRes = await client.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt FROM tasks WHERE org_id = $1 AND state IN ('leased', 'running')`,
        [orgId],
      );
      if (Number(activeRes.rows[0]?.cnt ?? 0) >= maxActive) {
        return null;
      }

      const candidate = await client.query<{ id: string; run_id: string }>(
        `SELECT id, run_id FROM tasks
         WHERE org_id = $1 AND state = 'ready' AND kind <> 'human_gate' AND available_at <= now()
         ORDER BY available_at ASC, run_id ASC, id ASC
         FOR UPDATE SKIP LOCKED
         LIMIT 1`,
        [orgId],
      );
      const picked = candidate.rows[0];
      if (!picked) return null;

      const updated = await client.query<{
        id: string;
        run_id: string;
        node_key: string;
        generation: number;
        kind: TaskKind;
        state: TaskState;
        input: Record<string, unknown>;
        failure_code: string | null;
        available_at: Date;
        lease_epoch: string;
        lease_owner: string;
        lease_until: Date;
        attempt_no: number;
        max_attempts: number;
      }>(
        `UPDATE tasks
         SET state = 'leased',
             lease_epoch = lease_epoch + 1,
             lease_owner = $4,
             lease_until = now() + ($5::text || ' seconds')::interval,
             attempt_no = attempt_no + 1
         WHERE org_id = $1 AND run_id = $2 AND id = $3 AND state = 'ready'
         RETURNING *`,
        [orgId, picked.run_id, picked.id, workerId, String(leaseSeconds)],
      );
      const row = updated.rows[0];
      if (!row) return null;

      await client.query(
        `UPDATE runs SET state = 'running' WHERE org_id = $1 AND id = $2 AND state = 'queued'`,
        [orgId, row.run_id],
      );

      const runRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM runs WHERE org_id = $1 AND id = $2`,
        [orgId, row.run_id],
      );
      const r = runRes.rows[0]!;

      return {
        task: {
          orgId,
          runId: row.run_id,
          id: row.id,
          nodeKey: row.node_key,
          generation: row.generation,
          kind: row.kind,
          state: row.state,
          input: row.input,
          failureCode: row.failure_code,
          availableAt: row.available_at.toISOString(),
          leaseEpoch: Number(row.lease_epoch),
          leaseOwner: row.lease_owner,
          leaseUntil: row.lease_until.toISOString(),
          attemptNo: row.attempt_no,
          maxAttempts: row.max_attempts,
        },
        run: {
          orgId,
          id: String(r.id),
          projectId: String(r.project_id),
          specId: String(r.spec_id),
          templateId: String(r.template_id),
          requestKey: String(r.request_key),
          inputSha: String(r.input_sha),
          targetRef: String(r.target_ref),
          baseSha: String(r.base_sha),
          headSha: r.head_sha ? String(r.head_sha) : null,
          generation: Number(r.generation),
          state: r.state as RunState,
          policySnapshot: (r.policy_snapshot as Record<string, unknown>) ?? {},
          reworkLeft: Number(r.rework_left),
          deadlineAt: new Date(String(r.deadline_at)).toISOString(),
          createdAt: new Date(String(r.created_at)).toISOString(),
        },
      };
    });
  }

  async renewLeaseFenced(input: {
    orgId: string;
    runId: string;
    taskId: string;
    generation: number;
    leaseEpoch: number;
    leaseOwner: string;
    leaseSeconds?: number;
  }): Promise<boolean> {
    return withOrgTransaction(this.pool, input.orgId, async (client) => {
      const res = await client.query(
        `UPDATE tasks
         SET state = 'running',
             lease_until = now() + ($7::text || ' seconds')::interval
         WHERE org_id = $1
           AND run_id = $2
           AND id = $3
           AND generation = $4
           AND lease_epoch = $5
           AND lease_owner = $6
           AND state IN ('leased', 'running')
           AND lease_until >= now()`,
        [
          input.orgId,
          input.runId,
          input.taskId,
          input.generation,
          input.leaseEpoch,
          input.leaseOwner,
          String(input.leaseSeconds ?? 60),
        ],
      );
      return (res.rowCount ?? 0) > 0;
    });
  }

  async reapExpiredLeasesPaginated(orgId: string, pageSize = 100): Promise<number> {
    let totalReaped = 0;
    while (true) {
      const count = await withOrgTransaction(this.pool, orgId, async (client) => {
        const expired = await client.query<{
          id: string;
          run_id: string;
          attempt_no: number;
          max_attempts: number;
        }>(
          `SELECT id, run_id, attempt_no, max_attempts FROM tasks
           WHERE org_id = $1 AND state IN ('leased', 'running') AND lease_until < now()
           ORDER BY lease_until ASC
           FOR UPDATE SKIP LOCKED
           LIMIT $2`,
          [orgId, pageSize],
        );
        if (expired.rows.length === 0) return 0;

        for (const row of expired.rows) {
          const nextState: TaskState = row.attempt_no < row.max_attempts ? 'ready' : 'failed';
          await client.query(
            `UPDATE tasks
             SET state = $4,
                 lease_owner = NULL,
                 lease_until = NULL,
                 failure_code = CASE WHEN $4 = 'failed' THEN 'lease_expired_attempts_exhausted' ELSE 'lease_expired_requeued' END,
                 available_at = now()
             WHERE org_id = $1 AND run_id = $2 AND id = $3`,
            [orgId, row.run_id, row.id, nextState],
          );
          await client.query(
            `DELETE FROM resource_locks WHERE org_id = $1 AND run_id = $2 AND task_id = $3`,
            [orgId, row.run_id, row.id],
          );
          if (nextState === 'failed') {
            await client.query(
              `UPDATE runs SET state = 'failed' WHERE org_id = $1 AND id = $2 AND state IN ('queued', 'running')`,
              [orgId, row.run_id],
            );
          }
        }
        return expired.rows.length;
      });
      totalReaped += count;
      if (count < pageSize) break;
    }
    return totalReaped;
  }

  async appendAuditEvent(input: {
    orgId: string;
    runId?: string;
    eventKey?: string;
    eventType: string;
    actorSubject: string;
    payload?: Record<string, unknown>;
  }): Promise<void> {
    await withOrgTransaction(this.pool, input.orgId, async (client) => {
      await client.query(
        `INSERT INTO audit_events (org_id, run_id, event_key, event_type, actor_subject, payload)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (org_id, event_key) DO NOTHING`,
        [
          input.orgId,
          input.runId ?? null,
          input.eventKey ?? crypto.randomUUID(),
          input.eventType,
          input.actorSubject,
          JSON.stringify(input.payload ?? {}),
        ],
      );
    });
  }
}
