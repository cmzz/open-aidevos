import crypto from 'node:crypto';
import type {
  EdgeKind,
  RunState,
  TaskKind,
  TaskState,
  WorkflowDefinition,
} from '@aidevos-open/contracts';
import { validateAndCompileWorkflow } from '@aidevos-open/openspec';
import {
  buildCandidateBranchRef,
  classifyFailureCode,
  decideNextTransition,
  DEFAULT_INFRA_MAX_ATTEMPTS,
  DEFAULT_LEASE_SECONDS,
  sortResourceLocksDeterministically,
  verifyLeaseFencing,
} from './index.js';

export interface ScheduledTemplate {
  orgId: string;
  id: string;
  slug: string;
  version: number;
  definition: WorkflowDefinition;
  definitionSha: string;
}

export interface ScheduledRun {
  orgId: string;
  id: string;
  projectId: string;
  specId: string;
  specChangeKey: string;
  templateId: string;
  requestKey: string;
  inputSha: string;
  targetRef: string;
  sourceRef: string;
  baseSha: string;
  headSha: string | null;
  diffSha: string | null;
  generation: number;
  state: RunState;
  reworkLeft: number;
  deadlineAtMs: number;
  createdAt: string;
  lastFailureFingerprint: string | null;
}

export interface ScheduledTask {
  orgId: string;
  runId: string;
  id: string;
  nodeKey: string;
  generation: number;
  kind: TaskKind;
  state: TaskState;
  input: Record<string, unknown>;
  resourceLocks: string[];
  failureCode: string | null;
  availableAtMs: number;
  leaseEpoch: number;
  leaseOwner: string | null;
  leaseUntilMs: number | null;
  attemptNo: number;
  maxAttempts: number;
  output?: Record<string, unknown>;
}

export interface ScheduledEdge {
  fromTaskId: string;
  toTaskId: string;
  kind: EdgeKind;
  maxLoops: number;
  loopsUsed: number;
}

export interface ActiveResourceLock {
  orgId: string;
  lockKey: string;
  runId: string;
  taskId: string;
  leaseEpoch: number;
  leaseUntilMs: number;
}

export interface OrgQuotaConfig {
  maxActiveTasks: number;
  maxQueuedRuns: number;
  maxRunSeconds: number;
}

export interface ClaimedTaskEnvelope {
  run: ScheduledRun;
  task: ScheduledTask;
}

/**
 * Deterministic in-process DAG & Lease Fencing Scheduler Engine.
 * Mirrors the exact 12-table PostgreSQL semantics (generation bumping, lease_epoch fencing,
 * fair org quota admission, sorted resource_locks, bounded failure_loop, and paginated lease reaping).
 */
export class DagSchedulerEngine {
  private readonly templates = new Map<string, ScheduledTemplate>();
  private readonly runs = new Map<string, ScheduledRun>();
  private readonly runsByRequestKey = new Map<string, string>();
  private readonly tasksByRun = new Map<string, ScheduledTask[]>();
  private readonly edgesByRun = new Map<string, ScheduledEdge[]>();
  private readonly locks = new Map<string, ActiveResourceLock>();
  private readonly quotas = new Map<string, OrgQuotaConfig>();
  private nowFn: () => number;

  constructor(options: { nowFn?: () => number } = {}) {
    this.nowFn = options.nowFn ?? (() => Date.now());
  }

  setClock(nowFn: () => number): void {
    this.nowFn = nowFn;
  }

  setOrgQuota(orgId: string, quota: OrgQuotaConfig): void {
    this.quotas.set(orgId, quota);
  }

  getOrgQuota(orgId: string): OrgQuotaConfig {
    return (
      this.quotas.get(orgId) ?? {
        maxActiveTasks: 20,
        maxQueuedRuns: 200,
        maxRunSeconds: 3600,
      }
    );
  }

  registerTemplate(orgId: string, rawDefinition: unknown, id = crypto.randomUUID()): ScheduledTemplate {
    const compiled = validateAndCompileWorkflow(rawDefinition);
    const tpl: ScheduledTemplate = {
      orgId,
      id,
      slug: compiled.definition.slug,
      version: compiled.definition.version,
      definition: compiled.definition,
      definitionSha: compiled.definitionSha,
    };
    this.templates.set(`${orgId}:${tpl.id}`, tpl);
    return tpl;
  }

  listTemplates(orgId: string): ScheduledTemplate[] {
    return [...this.templates.values()].filter((t) => t.orgId === orgId);
  }

  getTemplateBySlug(orgId: string, slug: string): ScheduledTemplate | null {
    const matches = this.listTemplates(orgId)
      .filter((t) => t.slug === slug)
      .sort((a, b) => b.version - a.version);
    return matches[0] ?? null;
  }

  createRun(input: {
    orgId: string;
    orgSlug?: string;
    projectId: string;
    specId: string;
    specChangeKey: string;
    specBundleSha: string;
    templateId: string;
    requestKey: string;
    targetRef: string;
    baseSha: string;
    reworkBudget?: number;
  }): { created: boolean; run: ScheduledRun; tasks: ScheduledTask[]; edges: ScheduledEdge[] } {
    const tpl = this.templates.get(`${input.orgId}:${input.templateId}`);
    if (!tpl) {
      throw new Error(`Workflow template "${input.templateId}" not found`);
    }

    const inputSha = crypto
      .createHash('sha256')
      .update(
        JSON.stringify({
          projectId: input.projectId,
          specId: input.specId,
          specBundleSha: input.specBundleSha,
          templateId: tpl.id,
          templateSha: tpl.definitionSha,
          targetRef: input.targetRef,
          baseSha: input.baseSha,
        }),
      )
      .digest('hex');

    const reqLookup = `${input.orgId}:${input.projectId}:${input.requestKey}`;
    const existingRunId = this.runsByRequestKey.get(reqLookup);
    if (existingRunId) {
      const existing = this.runs.get(existingRunId)!;
      if (existing.inputSha !== inputSha) {
        throw Object.assign(new Error('requestKey conflict: inputSha differs from original run'), {
          statusCode: 409,
          code: 'REQUEST_KEY_CONFLICT',
        });
      }
      return {
        created: false,
        run: existing,
        tasks: this.tasksByRun.get(existing.id) ?? [],
        edges: this.edgesByRun.get(existing.id) ?? [],
      };
    }

    const quota = this.getOrgQuota(input.orgId);
    const queuedCount = [...this.runs.values()].filter(
      (r) => r.orgId === input.orgId && (r.state === 'queued' || r.state === 'running'),
    ).length;
    if (queuedCount >= quota.maxQueuedRuns) {
      throw Object.assign(new Error('Org max_queued_runs quota exceeded'), {
        statusCode: 429,
        code: 'QUOTA_EXCEEDED',
      });
    }

    const compiled = validateAndCompileWorkflow(tpl.definition);
    const runId = crypto.randomUUID();
    const now = this.nowFn();
    const run: ScheduledRun = {
      orgId: input.orgId,
      id: runId,
      projectId: input.projectId,
      specId: input.specId,
      specChangeKey: input.specChangeKey,
      templateId: tpl.id,
      requestKey: input.requestKey,
      inputSha,
      targetRef: input.targetRef,
      sourceRef: buildCandidateBranchRef(input.orgSlug ?? 'org', runId, 1),
      baseSha: input.baseSha,
      headSha: null,
      diffSha: null,
      generation: 1,
      state: 'queued',
      reworkLeft: input.reworkBudget ?? 2,
      deadlineAtMs: now + quota.maxRunSeconds * 1000,
      createdAt: new Date(now).toISOString(),
      lastFailureFingerprint: null,
    };

    const taskIdByNodeKey = new Map<string, string>();
    const tasks: ScheduledTask[] = compiled.definition.nodes.map((node) => {
      const taskId = crypto.randomUUID();
      taskIdByNodeKey.set(node.key, taskId);
      const isEntry = compiled.entryNodeKeys.includes(node.key);
      return {
        orgId: input.orgId,
        runId,
        id: taskId,
        nodeKey: node.key,
        generation: 1,
        kind: node.kind,
        state: isEntry ? (node.kind === 'human_gate' ? 'blocked' : 'ready') : 'waiting',
        input: {
          backend: node.backend,
          modelRoute: node.modelRoute,
          network: node.network,
          commands: node.commands,
          immutablePaths: node.immutablePaths,
          allowedWriteGlobs: node.allowedWriteGlobs,
          approverPolicy: node.approverPolicy,
          action: node.action,
          readOnly: node.readOnly,
          timeoutSeconds: node.timeoutSeconds,
        },
        resourceLocks: sortResourceLocksDeterministically(node.resourceLocks ?? []),
        failureCode: null,
        availableAtMs: now,
        leaseEpoch: 0,
        leaseOwner: null,
        leaseUntilMs: null,
        attemptNo: 0,
        maxAttempts: DEFAULT_INFRA_MAX_ATTEMPTS,
      };
    });

    const edges: ScheduledEdge[] = compiled.edges.map((e) => ({
      fromTaskId: taskIdByNodeKey.get(e.from)!,
      toTaskId: taskIdByNodeKey.get(e.to)!,
      kind: e.kind,
      maxLoops: e.maxLoops,
      loopsUsed: 0,
    }));

    this.runs.set(runId, run);
    this.runsByRequestKey.set(reqLookup, runId);
    this.tasksByRun.set(runId, tasks);
    this.edgesByRun.set(runId, edges);

    return { created: true, run, tasks, edges };
  }

  getRun(orgId: string, runId: string): { run: ScheduledRun; tasks: ScheduledTask[]; edges: ScheduledEdge[] } | null {
    const run = this.runs.get(runId);
    if (!run || run.orgId !== orgId) return null;
    return {
      run,
      tasks: this.tasksByRun.get(runId) ?? [],
      edges: this.edgesByRun.get(runId) ?? [],
    };
  }

  listRuns(orgId: string): ScheduledRun[] {
    return [...this.runs.values()]
      .filter((r) => r.orgId === orgId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  claimNextTask(input: {
    orgId?: string;
    workerId: string;
    leaseSeconds?: number;
    allowSystem?: boolean;
  }): ClaimedTaskEnvelope | null {
    const now = this.nowFn();
    const leaseSec = input.leaseSeconds ?? DEFAULT_LEASE_SECONDS;
    const allowSystem = input.allowSystem === true;

    const allTasks = [...this.tasksByRun.values()]
      .flat()
      .filter(
        (t) =>
          (!input.orgId || t.orgId === input.orgId) &&
          t.state === 'ready' &&
          t.kind !== 'human_gate' &&
          (allowSystem || t.kind !== 'system') &&
          t.availableAtMs <= now,
      )
      .sort((a, b) => a.availableAtMs - b.availableAtMs || a.runId.localeCompare(b.runId));

    for (const task of allTasks) {
      const quota = this.getOrgQuota(task.orgId);
      const activeForOrg = [...this.tasksByRun.values()]
        .flat()
        .filter((t) => t.orgId === task.orgId && (t.state === 'leased' || t.state === 'running'))
        .length;
      if (activeForOrg >= quota.maxActiveTasks) continue;

      // Check explicit resource locks in deterministic sorted order
      const contended = task.resourceLocks.some((lockKey) => {
        const held = this.locks.get(`${task.orgId}:${lockKey}`);
        return held && held.leaseUntilMs > now;
      });
      if (contended) continue;

      return this.leaseTaskInternal(task, input.workerId, leaseSec, now);
    }

    return null;
  }

  claimSpecificTask(input: {
    orgId: string;
    runId: string;
    taskId: string;
    workerId: string;
    leaseSeconds?: number;
  }): ClaimedTaskEnvelope | null {
    const now = this.nowFn();
    const task = this.findTask(input.orgId, input.runId, input.taskId);
    if (!task || task.state !== 'ready' || task.availableAtMs > now) return null;
    return this.leaseTaskInternal(task, input.workerId, input.leaseSeconds ?? DEFAULT_LEASE_SECONDS, now);
  }

  private leaseTaskInternal(
    task: ScheduledTask,
    workerId: string,
    leaseSec: number,
    now: number,
  ): ClaimedTaskEnvelope {
    const leaseUntilMs = now + leaseSec * 1000;
    task.state = 'leased';
    task.leaseEpoch += 1;
    task.leaseOwner = workerId;
    task.leaseUntilMs = leaseUntilMs;
    task.attemptNo += 1;

    for (const lockKey of task.resourceLocks) {
      this.locks.set(`${task.orgId}:${lockKey}`, {
        orgId: task.orgId,
        lockKey,
        runId: task.runId,
        taskId: task.id,
        leaseEpoch: task.leaseEpoch,
        leaseUntilMs,
      });
    }

    const run = this.runs.get(task.runId)!;
    if (run.state === 'queued') {
      run.state = 'running';
    }

    return { run, task };
  }

  heartbeatLease(input: {
    orgId: string;
    runId: string;
    taskId: string;
    generation: number;
    leaseEpoch: number;
    leaseOwner: string;
    leaseSeconds?: number;
  }): { ok: true; leaseUntilMs: number } | { ok: false; reason: string } {
    const task = this.findTask(input.orgId, input.runId, input.taskId);
    if (!task) return { ok: false, reason: 'task_not_found' };

    const now = this.nowFn();
    const fence = verifyLeaseFencing({ ...task, taskId: task.id }, { ...input, nowMs: now });
    if (!fence.ok) return fence;

    const leaseUntilMs = now + (input.leaseSeconds ?? DEFAULT_LEASE_SECONDS) * 1000;
    task.state = 'running';
    task.leaseUntilMs = leaseUntilMs;
    for (const lockKey of task.resourceLocks) {
      const lock = this.locks.get(`${task.orgId}:${lockKey}`);
      if (lock && lock.taskId === task.id && lock.leaseEpoch === task.leaseEpoch) {
        lock.leaseUntilMs = leaseUntilMs;
      }
    }
    return { ok: true, leaseUntilMs };
  }

  completeTask(input: {
    orgId: string;
    runId: string;
    taskId: string;
    generation: number;
    leaseEpoch: number;
    leaseOwner: string;
    status: 'succeeded' | 'failed';
    failureCode?: string;
    failureFingerprint?: string;
    headSha?: string;
    diffSha?: string;
    output?: Record<string, unknown>;
  }): { ok: true; run: ScheduledRun; action: string } | { ok: false; reason: string } {
    const task = this.findTask(input.orgId, input.runId, input.taskId);
    if (!task) return { ok: false, reason: 'task_not_found' };

    const now = this.nowFn();
    const fence = verifyLeaseFencing({ ...task, taskId: task.id }, { ...input, nowMs: now });
    if (!fence.ok) return fence;

    const run = this.runs.get(input.runId)!;

    // Fail-closed SHA immutability: verification scripts cannot mutate candidate headSha/diffSha
    if (task.kind === 'script' && input.status === 'succeeded') {
      if (input.headSha && run.headSha && input.headSha !== run.headSha) {
        return { ok: false, reason: 'verifier_head_sha_mismatch' };
      }
      if (input.diffSha && run.diffSha && input.diffSha !== run.diffSha) {
        return { ok: false, reason: 'verifier_diff_sha_mismatch' };
      }
    }

    this.releaseTaskLocks(task);

    if (task.kind === 'agent' && input.status === 'succeeded') {
      if (input.headSha) run.headSha = input.headSha;
      if (input.diffSha) run.diffSha = input.diffSha;
    }
    if (input.output) task.output = input.output;

    task.leaseOwner = null;
    task.leaseUntilMs = null;

    if (input.status === 'succeeded') {
      task.state = 'succeeded';
      task.failureCode = null;
      this.advanceDownstreamOnSuccess(run, task);
      return { ok: true, run, action: 'advanced' };
    }

    const code = input.failureCode ?? 'verification_failed';
    task.failureCode = code;
    const failureClass = classifyFailureCode(code);

    const edges = this.edgesByRun.get(run.id) ?? [];
    const loopEdge = edges.find((e) => e.fromTaskId === task.id && e.kind === 'failure_loop');
    const fingerprint = input.failureFingerprint ?? `${run.headSha ?? 'none'}:${task.nodeKey}:${code}`;
    const repeatedFingerprint = run.lastFailureFingerprint === fingerprint;

    const decision = decideNextTransition({
      failureClass,
      attemptNo: task.attemptNo,
      maxAttempts: task.maxAttempts,
      edgeLoopsUsed: loopEdge?.loopsUsed ?? 0,
      edgeMaxLoops: loopEdge?.maxLoops ?? 0,
      runReworkLeft: run.reworkLeft,
      repeatedFingerprint,
    });

    run.lastFailureFingerprint = fingerprint;

    if (decision.action === 'retry_infra') {
      task.state = 'ready';
      task.availableAtMs = now + decision.backoffMs;
      return { ok: true, run, action: 'retry_infra' };
    }

    if (decision.action === 'block_for_approval') {
      task.state = 'blocked';
      run.state = 'awaiting_review';
      return { ok: true, run, action: 'block_for_approval' };
    }

    if (decision.action === 'rework_loop' && loopEdge) {
      loopEdge.loopsUsed += 1;
      run.reworkLeft -= 1;
      run.generation += decision.nextGenerationDelta;
      run.sourceRef = buildCandidateBranchRef('org', run.id, run.generation);
      run.headSha = null;
      run.diffSha = null;

      // Reset loop target and all tasks downstream of it to the new generation
      const affected = this.collectReachableTaskIds(run.id, loopEdge.toTaskId);
      const allRunTasks = this.tasksByRun.get(run.id) ?? [];
      for (const t of allRunTasks) {
        if (affected.has(t.id)) {
          t.generation = run.generation;
          t.state = t.id === loopEdge.toTaskId ? 'ready' : 'waiting';
          t.leaseOwner = null;
          t.leaseUntilMs = null;
          t.attemptNo = 0;
          t.availableAtMs = now;
          t.failureCode = null;
        }
      }
      return { ok: true, run, action: 'rework_loop' };
    }

    task.state = 'failed';
    run.state = 'failed';
    return { ok: true, run, action: `failed:${decision.action === 'fail_run' ? decision.reason : 'exhausted'}` };
  }

  resolveHumanGate(input: {
    orgId: string;
    runId: string;
    approved: boolean;
    expectedGeneration: number;
    expectedHeadSha: string;
    actor: string;
    reason?: string;
  }): { ok: true; run: ScheduledRun } | { ok: false; reason: string } {
    const run = this.runs.get(input.runId);
    if (!run || run.orgId !== input.orgId) return { ok: false, reason: 'run_not_found' };
    if (run.generation !== input.expectedGeneration) return { ok: false, reason: 'generation_mismatch' };
    if (run.headSha !== input.expectedHeadSha) return { ok: false, reason: 'head_sha_mismatch' };

    const tasks = this.tasksByRun.get(run.id) ?? [];
    const gate = tasks.find((t) => t.kind === 'human_gate' && t.state === 'blocked');
    if (!gate) return { ok: false, reason: 'no_blocked_human_gate' };

    if (!input.approved) {
      gate.state = 'failed';
      gate.failureCode = `rejected_by:${input.actor}`;
      run.state = 'cancelled';
      return { ok: true, run };
    }

    gate.state = 'succeeded';
    gate.output = { approvedBy: input.actor, headSha: input.expectedHeadSha, generation: input.expectedGeneration };
    run.state = 'publishing';
    this.advanceDownstreamOnSuccess(run, gate);
    return { ok: true, run };
  }

  reapExpiredLeases(): { reapedTaskIds: string[] } {
    const now = this.nowFn();
    const reapedTaskIds: string[] = [];

    for (const tasks of this.tasksByRun.values()) {
      for (const task of tasks) {
        if (
          (task.state === 'leased' || task.state === 'running') &&
          task.leaseUntilMs !== null &&
          task.leaseUntilMs < now
        ) {
          this.releaseTaskLocks(task);
          task.leaseOwner = null;
          task.leaseUntilMs = null;
          if (task.attemptNo < task.maxAttempts) {
            task.state = 'ready';
            task.availableAtMs = now;
            task.failureCode = 'lease_expired_requeued';
          } else {
            task.state = 'failed';
            task.failureCode = 'lease_expired_attempts_exhausted';
            const run = this.runs.get(task.runId);
            if (run && (run.state === 'queued' || run.state === 'running')) {
              run.state = 'failed';
            }
          }
          reapedTaskIds.push(task.id);
        }
      }
    }

    return { reapedTaskIds };
  }

  cancelRun(orgId: string, runId: string, reason = 'cancelled_by_operator'): { ok: true; run: ScheduledRun } | { ok: false; reason: string } {
    const run = this.runs.get(runId);
    if (!run || run.orgId !== orgId) return { ok: false, reason: 'run_not_found' };
    if (run.state === 'published' || run.state === 'cancelled') {
      return { ok: false, reason: `cannot_cancel_${run.state}` };
    }
    run.state = 'cancelled';
    const tasks = this.tasksByRun.get(runId) ?? [];
    for (const t of tasks) {
      this.releaseTaskLocks(t);
      if (t.state !== 'succeeded') {
        t.state = 'cancelled';
        t.leaseOwner = null;
        t.leaseUntilMs = null;
        t.failureCode = reason;
      }
    }
    return { ok: true, run };
  }

  retryRun(orgId: string, runId: string): { ok: true; run: ScheduledRun } | { ok: false; reason: string } {
    const run = this.runs.get(runId);
    if (!run || run.orgId !== orgId) return { ok: false, reason: 'run_not_found' };
    if (run.state !== 'failed' && run.state !== 'cancelled') {
      return { ok: false, reason: `cannot_retry_${run.state}` };
    }
    const now = this.nowFn();
    run.generation += 1;
    run.sourceRef = buildCandidateBranchRef('org', run.id, run.generation);
    run.headSha = null;
    run.diffSha = null;
    run.state = 'queued';
    run.reworkLeft = Math.max(run.reworkLeft, 1);
    run.lastFailureFingerprint = null;

    const tasks = this.tasksByRun.get(runId) ?? [];
    const edges = this.edgesByRun.get(runId) ?? [];
    const incomingSuccess = new Set(edges.filter((e) => e.kind === 'success').map((e) => e.toTaskId));
    for (const t of tasks) {
      this.releaseTaskLocks(t);
      t.generation = run.generation;
      t.state = incomingSuccess.has(t.id) ? 'waiting' : 'ready';
      t.attemptNo = 0;
      t.failureCode = null;
      t.leaseOwner = null;
      t.leaseUntilMs = null;
      t.availableAtMs = now;
      t.output = undefined;
    }
    for (const e of edges) {
      e.loopsUsed = 0;
    }
    return { ok: true, run };
  }

  rebaseRunGeneration(
    orgId: string,
    runId: string,
    newBaseSha: string,
  ): { ok: true; run: ScheduledRun; previousGeneration: number } | { ok: false; reason: string } {
    const run = this.runs.get(runId);
    if (!run || run.orgId !== orgId) return { ok: false, reason: 'run_not_found' };
    if (run.reworkLeft <= 0) {
      return { ok: false, reason: 'rebase_budget_exhausted' };
    }
    const previousGeneration = run.generation;
    run.baseSha = newBaseSha;
    run.reworkLeft -= 1;
    const retried = this.retryRun(orgId, runId);
    if (!retried.ok) {
      // Allow rebasing awaiting_review / publishing / published runs too
      const now = this.nowFn();
      run.generation = previousGeneration + 1;
      run.sourceRef = buildCandidateBranchRef('org', run.id, run.generation);
      run.headSha = null;
      run.diffSha = null;
      run.state = 'queued';
      run.lastFailureFingerprint = null;
      const tasks = this.tasksByRun.get(runId) ?? [];
      const edges = this.edgesByRun.get(runId) ?? [];
      const incomingSuccess = new Set(edges.filter((e) => e.kind === 'success').map((e) => e.toTaskId));
      for (const t of tasks) {
        this.releaseTaskLocks(t);
        t.generation = run.generation;
        t.state = incomingSuccess.has(t.id) ? 'waiting' : 'ready';
        t.attemptNo = 0;
        t.failureCode = null;
        t.leaseOwner = null;
        t.leaseUntilMs = null;
        t.availableAtMs = now;
        t.output = undefined;
      }
      return { ok: true, run, previousGeneration };
    }
    return { ok: true, run: retried.run, previousGeneration };
  }

  holdRunForWave(orgId: string, runId: string, waveBatchId: string, waveIndex: number): void {
    const tasks = this.tasksByRun.get(runId) ?? [];
    for (const t of tasks) {
      if (t.orgId === orgId && t.state === 'ready') {
        t.state = 'blocked';
        t.failureCode = `wave_barrier:${waveBatchId}:w${waveIndex}`;
      }
    }
  }

  releaseWaveBarrier(orgId: string, waveBatchId: string, waveIndex: number): string[] {
    const marker = `wave_barrier:${waveBatchId}:w${waveIndex}`;
    const releasedRunIds: string[] = [];
    const now = this.nowFn();
    for (const [runId, tasks] of this.tasksByRun.entries()) {
      let released = false;
      for (const t of tasks) {
        if (t.orgId === orgId && t.state === 'blocked' && t.failureCode === marker) {
          t.state = 'ready';
          t.failureCode = null;
          t.availableAtMs = now;
          released = true;
        }
      }
      if (released) releasedRunIds.push(runId);
    }
    return releasedRunIds;
  }

  private findTask(orgId: string, runId: string, taskId: string): ScheduledTask | null {
    const tasks = this.tasksByRun.get(runId);
    if (!tasks) return null;
    return tasks.find((t) => t.orgId === orgId && t.id === taskId) ?? null;
  }

  private releaseTaskLocks(task: ScheduledTask): void {
    for (const lockKey of task.resourceLocks) {
      const key = `${task.orgId}:${lockKey}`;
      const lock = this.locks.get(key);
      if (lock && lock.taskId === task.id && lock.leaseEpoch === task.leaseEpoch) {
        this.locks.delete(key);
      }
    }
  }

  private advanceDownstreamOnSuccess(run: ScheduledRun, completedTask: ScheduledTask): void {
    const tasks = this.tasksByRun.get(run.id) ?? [];
    const edges = this.edgesByRun.get(run.id) ?? [];
    const taskById = new Map(tasks.map((t) => [t.id, t]));

    const outgoing = edges.filter((e) => e.fromTaskId === completedTask.id && e.kind === 'success');
    for (const edge of outgoing) {
      const next = taskById.get(edge.toTaskId);
      if (!next || next.state !== 'waiting') continue;

      const incomingSuccess = edges.filter((e) => e.toTaskId === next.id && e.kind === 'success');
      const allSatisfied = incomingSuccess.every((inc) => taskById.get(inc.fromTaskId)?.state === 'succeeded');
      if (!allSatisfied) continue;

      if (next.kind === 'human_gate') {
        next.state = 'blocked';
        run.state = 'awaiting_review';
      } else {
        next.state = 'ready';
        next.availableAtMs = this.nowFn();
      }
    }

    if (tasks.every((t) => t.state === 'succeeded')) {
      run.state = 'published';
    }
  }

  private collectReachableTaskIds(runId: string, startTaskId: string): Set<string> {
    const edges = this.edgesByRun.get(runId) ?? [];
    const visited = new Set<string>([startTaskId]);
    const queue = [startTaskId];
    while (queue.length > 0) {
      const current = queue.shift()!;
      for (const edge of edges) {
        if (edge.kind === 'success' && edge.fromTaskId === current && !visited.has(edge.toTaskId)) {
          visited.add(edge.toTaskId);
          queue.push(edge.toTaskId);
        }
      }
    }
    return visited;
  }
}
