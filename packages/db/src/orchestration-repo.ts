import crypto from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import {
  classifyFailureCode,
  type EdgeKind,
  type EvidenceKind,
  type PrState,
  type RunState,
  type SignatureEnvelope,
  type TaskKind,
  type TaskState,
  type WorkflowDefinition,
} from '@aidevos-open/contracts';
import { withOrgTransaction } from './index.js';

function stripNulCharacters(value: unknown): unknown {
  if (typeof value === 'string') {
    return value.replace(/\0/g, '');
  }
  if (Array.isArray(value)) {
    return value.map(stripNulCharacters);
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, nestedValue]) => [
        key.replace(/\0/g, ''),
        stripNulCharacters(nestedValue),
      ]),
    );
  }
  return value;
}

export function serializePgJsonb(value: unknown): string {
  return JSON.stringify(stripNulCharacters(value)) ?? 'null';
}

export interface TaskEdgeConnection {
  fromTask: string;
  toTask: string;
  kind: EdgeKind;
}

export function collectDownstreamTaskIds(
  startTaskId: string,
  edges: readonly TaskEdgeConnection[],
): string[] {
  const successors = new Map<string, string[]>();

  for (const edge of edges) {
    if (edge.kind !== 'success') continue;

    const existing = successors.get(edge.fromTask) ?? [];
    existing.push(edge.toTask);
    successors.set(edge.fromTask, existing);
  }

  const reachable = [startTaskId];
  const visited = new Set(reachable);
  let cursor = 0;

  while (cursor < reachable.length) {
    const currentTaskId = reachable[cursor]!;
    cursor += 1;

    for (const nextTaskId of successors.get(currentTaskId) ?? []) {
      if (visited.has(nextTaskId)) continue;

      visited.add(nextTaskId);
      reachable.push(nextTaskId);
    }
  }

  return reachable;
}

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
  sourceRef?: string | null;
  baseSha: string;
  headSha: string | null;
  diffSha?: string | null;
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
  output?: Record<string, unknown> | null;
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

export interface EvidenceRow {
  id: string;
  orgId: string;
  runId: string;
  taskId: string;
  generation: number;
  leaseEpoch: number;
  kind: EvidenceKind;
  slot: string;
  headSha: string | null;
  diffSha: string | null;
  objectSha: string;
  objectUri: string;
  envelope?: SignatureEnvelope | null;
  createdAt: string;
}

export interface PullRequestRow {
  orgId: string;
  runId: string;
  generation: number;
  projectId: string;
  attestationId: string;
  operationKey: string;
  sourceRef: string;
  targetRef: string;
  baseSha: string;
  headSha: string;
  externalId: string | null;
  url: string | null;
  state: PrState;
  createdAt: string;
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

function mapRunRow(orgId: string, r: Record<string, unknown>): RunRow {
  return {
    orgId,
    id: String(r.id),
    projectId: String(r.project_id),
    specId: String(r.spec_id),
    templateId: String(r.template_id),
    requestKey: String(r.request_key),
    inputSha: String(r.input_sha),
    targetRef: String(r.target_ref),
    sourceRef: r.source_ref ? String(r.source_ref) : null,
    baseSha: String(r.base_sha),
    headSha: r.head_sha ? String(r.head_sha) : null,
    diffSha: r.diff_sha ? String(r.diff_sha) : null,
    generation: Number(r.generation),
    state: r.state as RunState,
    policySnapshot: (r.policy_snapshot as Record<string, unknown>) ?? {},
    reworkLeft: Number(r.rework_left),
    deadlineAt: new Date(String(r.deadline_at)).toISOString(),
    createdAt: new Date(String(r.created_at)).toISOString(),
  };
}

function mapTaskRow(orgId: string, row: Record<string, unknown>): TaskRow {
  return {
    orgId,
    runId: String(row.run_id),
    id: String(row.id),
    nodeKey: String(row.node_key),
    generation: Number(row.generation),
    kind: row.kind as TaskKind,
    state: row.state as TaskState,
    input: (row.input as Record<string, unknown>) ?? {},
    output: (row.output as Record<string, unknown> | null) ?? null,
    failureCode: row.failure_code ? String(row.failure_code) : null,
    availableAt: new Date(String(row.available_at)).toISOString(),
    leaseEpoch: Number(row.lease_epoch),
    leaseOwner: row.lease_owner ? String(row.lease_owner) : null,
    leaseUntil: row.lease_until ? new Date(String(row.lease_until)).toISOString() : null,
    attemptNo: Number(row.attempt_no),
    maxAttempts: Number(row.max_attempts),
  };
}

/**
 * Production PostgreSQL persistence primitives for 002/010 DAG scheduler & lease fencing.
 * Uses strict org RLS via withOrgTransaction, row-locked org quotas, and FOR UPDATE SKIP LOCKED
 * for safe multi-worker claiming against PostgreSQL DB clock.
 */
export class PgOrchestrationRepository {
  constructor(private readonly pool: Pool) {}

  async listOrgIds(): Promise<string[]> {
    const res = await this.pool.query<{ id: string }>(`SELECT id FROM orgs ORDER BY created_at ASC`);
    return res.rows.map((r) => r.id);
  }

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

  async upsertWorkflowTemplate(tpl: WorkflowTemplateRow): Promise<WorkflowTemplateRow> {
    return withOrgTransaction(this.pool, tpl.orgId, async (client) => {
      const res = await client.query<{
        id: string;
        slug: string;
        version: number;
        definition: WorkflowDefinition;
        definition_sha: string;
      }>(
        `INSERT INTO workflow_templates (org_id, id, slug, version, definition, definition_sha)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (org_id, slug, version) DO UPDATE
           SET definition = EXCLUDED.definition,
               definition_sha = EXCLUDED.definition_sha
         RETURNING id, slug, version, definition, definition_sha`,
        [
          tpl.orgId,
          tpl.id,
          tpl.slug,
          tpl.version,
          serializePgJsonb(tpl.definition),
          tpl.definitionSha,
        ],
      );
      const r = res.rows[0]!;
      return {
        orgId: tpl.orgId,
        id: r.id,
        slug: r.slug,
        version: r.version,
        definition: r.definition,
        definitionSha: r.definition_sha,
      };
    });
  }

  async listWorkflowTemplates(orgId: string): Promise<WorkflowTemplateRow[]> {
    return withOrgTransaction(this.pool, orgId, async (client) => {
      const res = await client.query<{
        id: string;
        slug: string;
        version: number;
        definition: WorkflowDefinition;
        definition_sha: string;
      }>(
        `SELECT id, slug, version, definition, definition_sha
         FROM workflow_templates WHERE org_id = $1
         ORDER BY slug ASC, version DESC`,
        [orgId],
      );
      return res.rows.map((r) => ({
        orgId,
        id: r.id,
        slug: r.slug,
        version: r.version,
        definition: r.definition,
        definitionSha: r.definition_sha,
      }));
    });
  }

  async createRunWithGraph(
    orgId: string,
    run: RunRow,
    tasks: TaskRow[],
    edges: TaskEdgeRow[],
  ): Promise<{ created: boolean; run: RunRow }> {
    return withOrgTransaction(this.pool, orgId, async (client) => {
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
        return { created: false, run: mapRunRow(orgId, existing.rows[0]) };
      }

      await client.query(
        `INSERT INTO runs (
          org_id, id, project_id, spec_id, template_id, request_key, input_sha,
          target_ref, source_ref, base_sha, head_sha, diff_sha, generation, state, policy_snapshot,
          rework_left, deadline_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
        [
          run.orgId,
          run.id,
          run.projectId,
          run.specId,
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
          serializePgJsonb(run.policySnapshot),
          run.reworkLeft,
          run.deadlineAt,
        ],
      );

      for (const t of tasks) {
        await client.query(
          `INSERT INTO tasks (
            org_id, run_id, id, node_key, generation, kind, state, input, output,
            failure_code, available_at, lease_epoch, lease_owner, lease_until,
            attempt_no, max_attempts
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
          [
            t.orgId,
            t.runId,
            t.id,
            t.nodeKey,
            t.generation,
            t.kind,
            t.state,
            serializePgJsonb(t.input),
            t.output ? serializePgJsonb(t.output) : null,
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

  async listRuns(orgId: string): Promise<RunRow[]> {
    return withOrgTransaction(this.pool, orgId, async (client) => {
      const res = await client.query<Record<string, unknown>>(
        `SELECT * FROM runs WHERE org_id = $1 ORDER BY created_at DESC`,
        [orgId],
      );
      return res.rows.map((r) => mapRunRow(orgId, r));
    });
  }

  async getRunDetail(
    orgId: string,
    runId: string,
  ): Promise<{ run: RunRow; tasks: TaskRow[]; edges: TaskEdgeRow[] } | null> {
    return withOrgTransaction(this.pool, orgId, async (client) => {
      const runRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM runs WHERE org_id = $1 AND id = $2`,
        [orgId, runId],
      );
      if (!runRes.rows[0]) return null;

      const taskRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM tasks WHERE org_id = $1 AND run_id = $2 ORDER BY node_key ASC`,
        [orgId, runId],
      );
      const edgeRes = await client.query<{
        from_task: string;
        to_task: string;
        kind: EdgeKind;
        max_loops: number;
        loops_used: number;
      }>(
        `SELECT from_task, to_task, kind, max_loops, loops_used
         FROM task_edges WHERE org_id = $1 AND run_id = $2`,
        [orgId, runId],
      );

      return {
        run: mapRunRow(orgId, runRes.rows[0]),
        tasks: taskRes.rows.map((t) => mapTaskRow(orgId, t)),
        edges: edgeRes.rows.map((e) => ({
          orgId,
          runId,
          fromTask: e.from_task,
          toTask: e.to_task,
          kind: e.kind,
          maxLoops: e.max_loops,
          loopsUsed: e.loops_used,
        })),
      };
    });
  }

  /**
   * Claims the next worker-executable task ('agent' or 'script' ONLY — never 'human_gate' or 'system').
   * Locks quota_policies FOR UPDATE to prevent concurrent claims from exceeding max_active_tasks.
   */
  async claimNextTask(
    orgId: string,
    workerId: string,
    leaseSeconds = 60,
  ): Promise<PgClaimResult | null> {
    return withOrgTransaction(this.pool, orgId, async (client) => {
      const quotaRes = await client.query<{ max_active_tasks: number }>(
        `SELECT max_active_tasks FROM quota_policies WHERE org_id = $1 FOR UPDATE`,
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
         WHERE org_id = $1
           AND state = 'ready'
           AND kind NOT IN ('human_gate', 'system')
           AND available_at <= now()
         ORDER BY available_at ASC, run_id ASC, id ASC
         FOR UPDATE SKIP LOCKED
         LIMIT 1`,
        [orgId],
      );
      const picked = candidate.rows[0];
      if (!picked) return null;

      return this.leasePickedTask(client, orgId, picked.run_id, picked.id, workerId, leaseSeconds);
    });
  }

  /**
   * Exclusively for trusted control-plane publisher to claim a specific 'system' task by ID.
   */
  async claimSpecificSystemTask(
    orgId: string,
    runId: string,
    taskId: string,
    ownerId: string,
    leaseSeconds = 60,
  ): Promise<PgClaimResult | null> {
    return withOrgTransaction(this.pool, orgId, async (client) => {
      const candidate = await client.query<{ id: string; run_id: string }>(
        `SELECT id, run_id FROM tasks
         WHERE org_id = $1 AND run_id = $2 AND id = $3 AND kind = 'system' AND state = 'ready'
         FOR UPDATE SKIP LOCKED`,
        [orgId, runId, taskId],
      );
      const picked = candidate.rows[0];
      if (!picked) return null;
      return this.leasePickedTask(client, orgId, picked.run_id, picked.id, ownerId, leaseSeconds);
    });
  }

  private async leasePickedTask(
    client: PoolClient,
    orgId: string,
    runId: string,
    taskId: string,
    workerId: string,
    leaseSeconds: number,
  ): Promise<PgClaimResult | null> {
    const updated = await client.query<Record<string, unknown>>(
      `UPDATE tasks
       SET state = 'leased',
           lease_epoch = lease_epoch + 1,
           lease_owner = $4,
           lease_until = now() + ($5::text || ' seconds')::interval,
           attempt_no = attempt_no + 1
       WHERE org_id = $1 AND run_id = $2 AND id = $3 AND state = 'ready'
       RETURNING *`,
      [orgId, runId, taskId, workerId, String(leaseSeconds)],
    );
    const row = updated.rows[0];
    if (!row) return null;

    await client.query(
      `UPDATE runs SET state = 'running' WHERE org_id = $1 AND id = $2 AND state = 'queued'`,
      [orgId, runId],
    );

    const runRes = await client.query<Record<string, unknown>>(
      `SELECT * FROM runs WHERE org_id = $1 AND id = $2`,
      [orgId, runId],
    );
    return {
      task: mapTaskRow(orgId, row),
      run: mapRunRow(orgId, runRes.rows[0]!),
    };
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

  /**
   * Fenced terminal task completion verified against PostgreSQL DB clock (now()).
   * - Verifies all 6 fencing dimensions: (org_id, run_id, task_id, generation, lease_epoch, lease_owner).
   * - Fail-closed: 'script' tasks cannot overwrite run head_sha / diff_sha; mismatches abort the transaction.
   * - Atomically releases resource_locks and advances downstream DAG tasks / run state.
   */
  async completeTaskFenced(input: {
    orgId: string;
    runId: string;
    taskId: string;
    generation: number;
    leaseEpoch: number;
    leaseOwner: string;
    status: 'succeeded' | 'failed';
    failureCode?: string;
    headSha?: string;
    diffSha?: string;
    output?: Record<string, unknown>;
  }): Promise<{ ok: true; run: RunRow; action: string } | { ok: false; reason: string }> {
    return withOrgTransaction(this.pool, input.orgId, async (client) => {
      const taskRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM tasks
         WHERE org_id = $1 AND run_id = $2 AND id = $3
         FOR UPDATE`,
        [input.orgId, input.runId, input.taskId],
      );
      const taskRow = taskRes.rows[0];
      if (!taskRow) return { ok: false, reason: 'task_not_found' };

      const fenced = await client.query<{ valid: boolean }>(
        `SELECT (
           generation = $4
           AND lease_epoch = $5
           AND lease_owner = $6
           AND state IN ('leased', 'running')
           AND lease_until >= now()
         ) AS valid
         FROM tasks
         WHERE org_id = $1 AND run_id = $2 AND id = $3`,
        [
          input.orgId,
          input.runId,
          input.taskId,
          input.generation,
          input.leaseEpoch,
          input.leaseOwner,
        ],
      );
      if (!fenced.rows[0]?.valid) {
        return { ok: false, reason: 'lease_fencing_rejected' };
      }

      const runRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM runs WHERE org_id = $1 AND id = $2 FOR UPDATE`,
        [input.orgId, input.runId],
      );
      const runRow = runRes.rows[0]!;
      const taskKind = taskRow.kind as TaskKind;

      // Fail-closed SHA immutability for verification scripts
      if (taskKind === 'script' && input.status === 'succeeded') {
        const currentHead = runRow.head_sha ? String(runRow.head_sha) : null;
        const currentDiff = runRow.diff_sha ? String(runRow.diff_sha) : null;
        if (!currentHead || !currentDiff) {
          return { ok: false, reason: 'missing_candidate_sha_for_verification' };
        }
        if (input.headSha && input.headSha !== currentHead) {
          return { ok: false, reason: 'verifier_head_sha_mismatch' };
        }
        if (input.diffSha && input.diffSha !== currentDiff) {
          return { ok: false, reason: 'verifier_diff_sha_mismatch' };
        }
      }

      await client.query(
        `DELETE FROM resource_locks WHERE org_id = $1 AND run_id = $2 AND task_id = $3`,
        [input.orgId, input.runId, input.taskId],
      );

      if (taskKind === 'agent' && input.status === 'succeeded' && input.headSha && input.diffSha) {
        await client.query(
          `UPDATE runs SET head_sha = $3, diff_sha = $4 WHERE org_id = $1 AND id = $2`,
          [input.orgId, input.runId, input.headSha, input.diffSha],
        );
      }

      if (input.status === 'succeeded') {
        await client.query(
          `UPDATE tasks
           SET state = 'succeeded',
               failure_code = NULL,
               output = $4,
               lease_owner = NULL,
               lease_until = NULL
           WHERE org_id = $1 AND run_id = $2 AND id = $3`,
          [
            input.orgId,
            input.runId,
            input.taskId,
            input.output ? serializePgJsonb(input.output) : null,
          ],
        );

        // Advance downstream nodes whose success predecessors are all succeeded
        const outgoing = await client.query<{ to_task: string }>(
          `SELECT to_task FROM task_edges
           WHERE org_id = $1 AND run_id = $2 AND from_task = $3 AND kind = 'success'`,
          [input.orgId, input.runId, input.taskId],
        );

        let movedToReview = false;
        for (const edge of outgoing.rows) {
          const pendingPreds = await client.query<{ cnt: string }>(
            `SELECT count(*)::text AS cnt
             FROM task_edges e
             JOIN tasks t ON t.org_id = e.org_id AND t.run_id = e.run_id AND t.id = e.from_task
             WHERE e.org_id = $1 AND e.run_id = $2 AND e.to_task = $3 AND e.kind = 'success'
               AND t.state <> 'succeeded'`,
            [input.orgId, input.runId, edge.to_task],
          );
          if (Number(pendingPreds.rows[0]?.cnt ?? 0) === 0) {
            const nextRes = await client.query<{ kind: TaskKind }>(
              `UPDATE tasks SET state = 'ready', available_at = now()
               WHERE org_id = $1 AND run_id = $2 AND id = $3 AND state = 'waiting'
               RETURNING kind`,
              [input.orgId, input.runId, edge.to_task],
            );
            if (nextRes.rows[0]?.kind === 'human_gate') {
              movedToReview = true;
            }
          }
        }

        if (movedToReview) {
          await client.query(
            `UPDATE runs SET state = 'awaiting_review' WHERE org_id = $1 AND id = $2`,
            [input.orgId, input.runId],
          );
        } else {
          const incomplete = await client.query<{ cnt: string }>(
            `SELECT count(*)::text AS cnt FROM tasks
             WHERE org_id = $1 AND run_id = $2 AND state <> 'succeeded'`,
            [input.orgId, input.runId],
          );
          if (Number(incomplete.rows[0]?.cnt ?? 0) === 0) {
            await client.query(
              `UPDATE runs SET state = 'published' WHERE org_id = $1 AND id = $2`,
              [input.orgId, input.runId],
            );
          }
        }

        const updatedRun = await client.query<Record<string, unknown>>(
          `SELECT * FROM runs WHERE org_id = $1 AND id = $2`,
          [input.orgId, input.runId],
        );
        return { ok: true, run: mapRunRow(input.orgId, updatedRun.rows[0]!), action: 'advanced' };
      }

      // Failure path: check bounded failure_loop edge + rework_left
      const failureCode = input.failureCode ?? 'verification_failed';
      const failureClass = classifyFailureCode(input.failureCode);
      await client.query(
        `UPDATE tasks
         SET state = 'failed',
             failure_code = $4,
             output = $5,
             lease_owner = NULL,
             lease_until = NULL
         WHERE org_id = $1 AND run_id = $2 AND id = $3`,
        [
          input.orgId,
          input.runId,
          input.taskId,
          failureCode,
          input.output ? serializePgJsonb(input.output) : null,
        ],
      );

      if (failureClass === 'policy_denied') {
        await client.query(
          `UPDATE runs SET state = 'failed' WHERE org_id = $1 AND id = $2`,
          [input.orgId, input.runId],
        );
        const policyDeniedRun = await client.query<Record<string, unknown>>(
          `SELECT * FROM runs WHERE org_id = $1 AND id = $2`,
          [input.orgId, input.runId],
        );
        return { ok: true, run: mapRunRow(input.orgId, policyDeniedRun.rows[0]!), action: 'failed' };
      }

      const loopRes = await client.query<{ to_task: string; max_loops: number; loops_used: number }>(
        `SELECT to_task, max_loops, loops_used FROM task_edges
         WHERE org_id = $1 AND run_id = $2 AND from_task = $3 AND kind = 'failure_loop'
         LIMIT 1`,
        [input.orgId, input.runId, input.taskId],
      );
      const loopEdge = loopRes.rows[0];
      const reworkLeft = Number(runRow.rework_left);

      if (loopEdge && loopEdge.loops_used < loopEdge.max_loops && reworkLeft > 0) {
        const nextGen = Number(runRow.generation) + 1;
        const successEdgeRes = await client.query<{
          from_task: string;
          to_task: string;
          kind: EdgeKind;
        }>(
          `SELECT from_task, to_task, kind FROM task_edges
           WHERE org_id = $1 AND run_id = $2 AND kind = 'success'`,
          [input.orgId, input.runId],
        );
        const reachableIds = collectDownstreamTaskIds(
          loopEdge.to_task,
          successEdgeRes.rows.map((edge) => ({
            fromTask: edge.from_task,
            toTask: edge.to_task,
            kind: edge.kind,
          })),
        );

        await client.query(
          `UPDATE task_edges SET loops_used = loops_used + 1
           WHERE org_id = $1 AND run_id = $2 AND from_task = $3 AND to_task = $4 AND kind = 'failure_loop'`,
          [input.orgId, input.runId, input.taskId, loopEdge.to_task],
        );
        await client.query(
          `UPDATE runs
           SET source_ref = regexp_replace(source_ref, '/g[0-9]+$', '/g' || ($3::int)::text),
               generation = $3::int,
               rework_left = rework_left - 1,
               head_sha = NULL,
               diff_sha = NULL,
               state = 'running'
           WHERE org_id = $1 AND id = $2`,
          [input.orgId, input.runId, nextGen],
        );
        await client.query(
          `UPDATE tasks
           SET generation = $3,
               state = CASE WHEN id = $4 THEN 'ready'::task_state ELSE 'waiting'::task_state END,
               attempt_no = 0,
               failure_code = NULL,
               lease_owner = NULL,
               lease_until = NULL,
               available_at = now()
           WHERE org_id = $1 AND run_id = $2 AND id = ANY($5::uuid[])`,
          [input.orgId, input.runId, nextGen, loopEdge.to_task, reachableIds],
        );
        const updatedRun = await client.query<Record<string, unknown>>(
          `SELECT * FROM runs WHERE org_id = $1 AND id = $2`,
          [input.orgId, input.runId],
        );
        return { ok: true, run: mapRunRow(input.orgId, updatedRun.rows[0]!), action: 'rework_loop' };
      }

      await client.query(
        `UPDATE runs SET state = 'failed' WHERE org_id = $1 AND id = $2`,
        [input.orgId, input.runId],
      );
      const updatedRun = await client.query<Record<string, unknown>>(
        `SELECT * FROM runs WHERE org_id = $1 AND id = $2`,
        [input.orgId, input.runId],
      );
      return { ok: true, run: mapRunRow(input.orgId, updatedRun.rows[0]!), action: 'failed' };
    });
  }

  async resolveHumanGate(input: {
    orgId: string;
    runId: string;
    approved: boolean;
    expectedGeneration: number;
    expectedHeadSha: string;
    expectedDiffSha?: string;
    actor: string;
    reason?: string;
  }): Promise<{ ok: true; run: RunRow; gateTaskId: string } | { ok: false; reason: string }> {
    return withOrgTransaction(this.pool, input.orgId, async (client) => {
      const runRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM runs WHERE org_id = $1 AND id = $2 FOR UPDATE`,
        [input.orgId, input.runId],
      );
      const run = runRes.rows[0];
      if (!run) return { ok: false, reason: 'run_not_found' };
      if (Number(run.generation) !== input.expectedGeneration) {
        return { ok: false, reason: 'stale_generation_approval' };
      }
      if (String(run.head_sha ?? '') !== input.expectedHeadSha) {
        return { ok: false, reason: 'head_sha_mismatch' };
      }
      if (input.expectedDiffSha && String(run.diff_sha ?? '') !== input.expectedDiffSha) {
        return { ok: false, reason: 'diff_sha_mismatch' };
      }

      const gateRes = await client.query<{ id: string }>(
        `SELECT id FROM tasks
         WHERE org_id = $1 AND run_id = $2 AND kind = 'human_gate' AND state IN ('ready', 'blocked')
         FOR UPDATE`,
        [input.orgId, input.runId],
      );
      const gate = gateRes.rows[0];
      if (!gate) return { ok: false, reason: 'no_pending_human_gate' };

      if (!input.approved) {
        await client.query(
          `UPDATE tasks SET state = 'failed', failure_code = $4 WHERE org_id = $1 AND run_id = $2 AND id = $3`,
          [input.orgId, input.runId, gate.id, input.reason ?? 'human_rejected'],
        );
        await client.query(
          `UPDATE runs SET state = 'failed' WHERE org_id = $1 AND id = $2`,
          [input.orgId, input.runId],
        );
      } else {
        await client.query(
          `UPDATE tasks SET state = 'succeeded', output = $4 WHERE org_id = $1 AND run_id = $2 AND id = $3`,
          [
            input.orgId,
            input.runId,
            gate.id,
            serializePgJsonb({ approvedBy: input.actor }),
          ],
        );
        await client.query(
          `UPDATE tasks SET state = 'ready', available_at = now()
           WHERE org_id = $1 AND run_id = $2
             AND id IN (
               SELECT to_task FROM task_edges
               WHERE org_id = $1 AND run_id = $2 AND from_task = $3 AND kind = 'success'
             )
             AND state = 'waiting'`,
          [input.orgId, input.runId, gate.id],
        );
        await client.query(
          `UPDATE runs SET state = 'publishing' WHERE org_id = $1 AND id = $2`,
          [input.orgId, input.runId],
        );
      }

      const updated = await client.query<Record<string, unknown>>(
        `SELECT * FROM runs WHERE org_id = $1 AND id = $2`,
        [input.orgId, input.runId],
      );
      return { ok: true, run: mapRunRow(input.orgId, updated.rows[0]!), gateTaskId: gate.id };
    });
  }

  async recordEvidence(record: Omit<EvidenceRow, 'id' | 'createdAt'> & { id?: string }): Promise<EvidenceRow> {
    return withOrgTransaction(this.pool, record.orgId, async (client) => {
      const id = record.id ?? crypto.randomUUID();
      const res = await client.query<{ id: string; created_at: Date }>(
        `INSERT INTO artifacts_evidence (
           org_id, run_id, id, task_id, generation, lease_epoch, kind, slot,
           head_sha, diff_sha, object_sha, object_uri, envelope
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
         ON CONFLICT (org_id, run_id, task_id, generation, lease_epoch, kind, slot)
         DO NOTHING
         RETURNING id, created_at`,
        [
          record.orgId,
          record.runId,
          id,
          record.taskId,
          record.generation,
          record.leaseEpoch,
          record.kind,
          record.slot,
          record.headSha,
          record.diffSha,
          record.objectSha,
          record.objectUri,
          record.envelope ? serializePgJsonb(record.envelope) : null,
        ],
      );
      const row = res.rows[0];
      return {
        ...record,
        id: row?.id ?? id,
        createdAt: (row?.created_at ?? new Date()).toISOString(),
      };
    });
  }

  async listEvidence(orgId: string, runId: string, generation?: number): Promise<EvidenceRow[]> {
    return withOrgTransaction(this.pool, orgId, async (client) => {
      const res = await client.query<Record<string, unknown>>(
        generation === undefined
          ? `SELECT * FROM artifacts_evidence WHERE org_id = $1 AND run_id = $2 ORDER BY created_at ASC`
          : `SELECT * FROM artifacts_evidence WHERE org_id = $1 AND run_id = $2 AND generation = $3 ORDER BY created_at ASC`,
        generation === undefined ? [orgId, runId] : [orgId, runId, generation],
      );
      return res.rows.map((r) => ({
        id: String(r.id),
        orgId,
        runId: String(r.run_id),
        taskId: String(r.task_id),
        generation: Number(r.generation),
        leaseEpoch: Number(r.lease_epoch),
        kind: r.kind as EvidenceKind,
        slot: String(r.slot),
        headSha: r.head_sha ? String(r.head_sha) : null,
        diffSha: r.diff_sha ? String(r.diff_sha) : null,
        objectSha: String(r.object_sha),
        objectUri: String(r.object_uri),
        envelope: (r.envelope as SignatureEnvelope | null) ?? null,
        createdAt: new Date(String(r.created_at)).toISOString(),
      }));
    });
  }

  async upsertPullRequestIntent(pr: Omit<PullRequestRow, 'createdAt'>): Promise<PullRequestRow> {
    return withOrgTransaction(this.pool, pr.orgId, async (client) => {
      const res = await client.query<Record<string, unknown>>(
        `INSERT INTO pull_requests (
           org_id, run_id, generation, project_id, attestation_id, operation_key,
           source_ref, target_ref, base_sha, head_sha, external_id, url, state
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
         ON CONFLICT (org_id, run_id, generation) DO UPDATE
           SET external_id = COALESCE(EXCLUDED.external_id, pull_requests.external_id),
               url = COALESCE(EXCLUDED.url, pull_requests.url),
               state = EXCLUDED.state
         RETURNING *`,
        [
          pr.orgId,
          pr.runId,
          pr.generation,
          pr.projectId,
          pr.attestationId,
          pr.operationKey,
          pr.sourceRef,
          pr.targetRef,
          pr.baseSha,
          pr.headSha,
          pr.externalId,
          pr.url,
          pr.state,
        ],
      );
      const r = res.rows[0]!;
      return {
        orgId: pr.orgId,
        runId: String(r.run_id),
        generation: Number(r.generation),
        projectId: String(r.project_id),
        attestationId: String(r.attestation_id),
        operationKey: String(r.operation_key),
        sourceRef: String(r.source_ref),
        targetRef: String(r.target_ref),
        baseSha: String(r.base_sha),
        headSha: String(r.head_sha),
        externalId: r.external_id ? String(r.external_id) : null,
        url: r.url ? String(r.url) : null,
        state: r.state as PrState,
        createdAt: new Date(String(r.created_at)).toISOString(),
      };
    });
  }

  async getPullRequest(orgId: string, runId: string, generation: number): Promise<PullRequestRow | null> {
    return withOrgTransaction(this.pool, orgId, async (client) => {
      const res = await client.query<Record<string, unknown>>(
        `SELECT * FROM pull_requests WHERE org_id = $1 AND run_id = $2 AND generation = $3`,
        [orgId, runId, generation],
      );
      const r = res.rows[0];
      if (!r) return null;
      return {
        orgId,
        runId: String(r.run_id),
        generation: Number(r.generation),
        projectId: String(r.project_id),
        attestationId: String(r.attestation_id),
        operationKey: String(r.operation_key),
        sourceRef: String(r.source_ref),
        targetRef: String(r.target_ref),
        baseSha: String(r.base_sha),
        headSha: String(r.head_sha),
        externalId: r.external_id ? String(r.external_id) : null,
        url: r.url ? String(r.url) : null,
        state: r.state as PrState,
        createdAt: new Date(String(r.created_at)).toISOString(),
      };
    });
  }

  async markPullRequestState(
    orgId: string,
    runId: string,
    generation: number,
    state: PrState,
  ): Promise<void> {
    await withOrgTransaction(this.pool, orgId, async (client) => {
      await client.query(
        `UPDATE pull_requests SET state = $4 WHERE org_id = $1 AND run_id = $2 AND generation = $3`,
        [orgId, runId, generation, state],
      );
    });
  }

  async listAuditEvents(
    orgId: string,
    runId?: string,
  ): Promise<
    Array<{
      id: number;
      orgId: string;
      runId: string | null;
      eventKey: string;
      eventType: string;
      actorSubject: string;
      payload: Record<string, unknown>;
      createdAt: string;
    }>
  > {
    return withOrgTransaction(this.pool, orgId, async (client) => {
      const res = await client.query<Record<string, unknown>>(
        runId
          ? `SELECT * FROM audit_events WHERE org_id = $1 AND run_id = $2 ORDER BY id ASC`
          : `SELECT * FROM audit_events WHERE org_id = $1 ORDER BY id ASC`,
        runId ? [orgId, runId] : [orgId],
      );
      return res.rows.map((r) => ({
        id: Number(r.id),
        orgId,
        runId: r.run_id ? String(r.run_id) : null,
        eventKey: String(r.event_key),
        eventType: String(r.event_type),
        actorSubject: String(r.actor_subject),
        payload: (r.payload as Record<string, unknown>) ?? {},
        createdAt: new Date(String(r.created_at)).toISOString(),
      }));
    });
  }

  async claimNextTaskAcrossOrgs(
    workerId: string,
    leaseSeconds = 60,
    orgId?: string,
  ): Promise<PgClaimResult | null> {
    const orgIds = orgId ? [orgId] : await this.listOrgIds();
    for (const oid of orgIds) {
      const claimed = await this.claimNextTask(oid, workerId, leaseSeconds);
      if (claimed) return claimed;
    }
    return null;
  }

  async cancelRun(orgId: string, runId: string, reason = 'cancelled_by_operator'): Promise<RunRow | null> {
    return withOrgTransaction(this.pool, orgId, async (client) => {
      const res = await client.query<Record<string, unknown>>(
        `UPDATE runs SET state = 'cancelled'
         WHERE org_id = $1 AND id = $2 AND state NOT IN ('published', 'cancelled')
         RETURNING *`,
        [orgId, runId],
      );
      if (!res.rows[0]) return null;
      await client.query(
        `UPDATE tasks
         SET state = 'cancelled', lease_owner = NULL, lease_until = NULL, failure_code = $3
         WHERE org_id = $1 AND run_id = $2 AND state <> 'succeeded'`,
        [orgId, runId, reason],
      );
      await client.query(`DELETE FROM resource_locks WHERE org_id = $1 AND run_id = $2`, [orgId, runId]);
      return mapRunRow(orgId, res.rows[0]);
    });
  }

  async rebaseOrRetryRun(
    orgId: string,
    runId: string,
    newBaseSha?: string,
  ): Promise<{ run: RunRow; previousGeneration: number } | null> {
    return withOrgTransaction(this.pool, orgId, async (client) => {
      const cur = await client.query<Record<string, unknown>>(
        `SELECT * FROM runs WHERE org_id = $1 AND id = $2 FOR UPDATE`,
        [orgId, runId],
      );
      const row = cur.rows[0];
      if (!row) return null;
      const previousGeneration = Number(row.generation);
      const nextGen = previousGeneration + 1;
      const nextSourceRef = `refs/heads/ai-delivery/org/${runId}/g${nextGen}`;
      const updated = await client.query<Record<string, unknown>>(
        `UPDATE runs
         SET generation = $3,
             base_sha = COALESCE($4, base_sha),
             source_ref = $5,
             head_sha = NULL,
             diff_sha = NULL,
             state = 'queued',
             rework_left = GREATEST(rework_left - 1, 0)
         WHERE org_id = $1 AND id = $2
         RETURNING *`,
        [orgId, runId, nextGen, newBaseSha ?? null, nextSourceRef],
      );
      await client.query(
        `UPDATE tasks t
         SET generation = $3,
             state = CASE
               WHEN EXISTS (
                 SELECT 1 FROM task_edges e
                 WHERE e.org_id = t.org_id AND e.run_id = t.run_id AND e.to_task = t.id AND e.kind = 'success'
               ) THEN 'waiting'::task_state
               ELSE 'ready'::task_state
             END,
             attempt_no = 0,
             failure_code = NULL,
             lease_owner = NULL,
             lease_until = NULL,
             available_at = now(),
             output = NULL
         WHERE t.org_id = $1 AND t.run_id = $2`,
        [orgId, runId, nextGen],
      );
      await client.query(
        `UPDATE task_edges SET loops_used = 0 WHERE org_id = $1 AND run_id = $2`,
        [orgId, runId],
      );
      await client.query(`DELETE FROM resource_locks WHERE org_id = $1 AND run_id = $2`, [orgId, runId]);
      return { run: mapRunRow(orgId, updated.rows[0]!), previousGeneration };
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
          const failureCode =
            nextState === 'failed' ? 'lease_expired_attempts_exhausted' : 'lease_expired_requeued';
          await client.query(
            `UPDATE tasks
             SET state = $4::task_state,
                 lease_owner = NULL,
                 lease_until = NULL,
                 failure_code = $5,
                 available_at = now()
             WHERE org_id = $1 AND run_id = $2 AND id = $3`,
            [orgId, row.run_id, row.id, nextState, failureCode],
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

  /**
   * Durable Batch Wave Barrier release (015/PG):
   * When a run in wave W merges, checks if all runs in (org_id, batchId, wave W) are now merged
   * or terminal; if so, atomically transitions wave W+1 blocked entry tasks from 'blocked' -> 'ready'.
   * Survives Control Plane restarts and works across multi-replica deployments without adding tables.
   */
  async releaseNextWaveOnRunMerged(orgId: string, mergedRunId: string): Promise<string[]> {
    return withOrgTransaction(this.pool, orgId, async (client) => {
      const mergedRes = await client.query<{
        batch_id: string | null;
        wave_index: string | null;
      }>(
        `SELECT policy_snapshot->>'waveBatchId' AS batch_id,
                policy_snapshot->>'waveIndex' AS wave_index
         FROM runs
         WHERE org_id = $1 AND id = $2`,
        [orgId, mergedRunId],
      );
      const batchId = mergedRes.rows[0]?.batch_id;
      const waveIndex = Number(mergedRes.rows[0]?.wave_index ?? 0);
      if (!batchId || !Number.isFinite(waveIndex) || waveIndex < 1) {
        return [];
      }

      // Check if any sibling run in the same wave is still unmerged & non-terminal
      const pendingRes = await client.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt
         FROM runs r
         WHERE r.org_id = $1
           AND r.policy_snapshot->>'waveBatchId' = $2
           AND (r.policy_snapshot->>'waveIndex')::int = $3
           AND r.id <> $4
           AND r.state NOT IN ('cancelled', 'failed')
           AND NOT EXISTS (
             SELECT 1 FROM pull_requests pr
             WHERE pr.org_id = r.org_id AND pr.run_id = r.id AND pr.state = 'merged'
           )`,
        [orgId, batchId, waveIndex, mergedRunId],
      );
      if (Number(pendingRes.rows[0]?.cnt ?? 0) > 0) {
        return [];
      }

      const nextWave = waveIndex + 1;
      const barrierCode = `wave_barrier:${batchId}:w${nextWave}`;
      const unlocked = await client.query<{ run_id: string }>(
        `UPDATE tasks t
         SET state = 'ready',
             failure_code = NULL,
             available_at = now()
         FROM runs r
         WHERE t.org_id = $1
           AND r.org_id = t.org_id
           AND r.id = t.run_id
           AND t.state = 'blocked'
           AND t.failure_code = $2
           AND r.policy_snapshot->>'waveBatchId' = $3
           AND (r.policy_snapshot->>'waveIndex')::int = $4
         RETURNING r.id AS run_id`,
        [orgId, barrierCode, batchId, nextWave],
      );
      return [...new Set(unlocked.rows.map((row) => row.run_id))];
    });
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
          serializePgJsonb(input.payload ?? {}),
        ],
      );
    });
  }
}
