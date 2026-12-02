import crypto from 'node:crypto';
import type {
  RunState,
  TaskKind,
  TaskState,
  WorkflowDefinition,
} from '@aidevos-open/contracts';
import type { PgOrchestrationRepository, RunRow, TaskRow } from '@aidevos-open/db';
import { validateAndCompileWorkflow } from '@aidevos-open/openspec';
import {
  buildCandidateBranchRef,
  DagSchedulerEngine,
  type ClaimedTaskEnvelope,
  type ScheduledRun,
  type ScheduledTask,
  type ScheduledTemplate,
} from '@aidevos-open/orchestration';

export interface OrchestratorTemplateView extends ScheduledTemplate {
  compiled: ReturnType<typeof validateAndCompileWorkflow>;
}

export interface OrchestratorRunView {
  id: string;
  orgId: string;
  projectId: string;
  specId: string;
  runKind: 'implementation' | 'spec_authoring';
  issueIntakeId?: string;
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
  deadlineAt: string;
  createdAt: string;
  initiatedBy?: string;
}

type IssueRunLineage = {
  runKind?: 'implementation' | 'spec_authoring';
  issueIntakeId?: string;
};

interface AgentOverride {
  backend?: string;
  model?: string;
  reviewerModel?: string;
}

function applyAgentOverride(
  task: {
    nodeKey: string;
    kind: TaskKind;
    input: Record<string, unknown>;
  },
  agentOverride?: AgentOverride,
): void {
  if (!agentOverride || task.kind !== 'agent') return;

  if (Boolean(task.input.readOnly)) {
    const reviewerModel = agentOverride.reviewerModel?.trim();
    if (reviewerModel) task.input.model = reviewerModel;
    return;
  }
  if (task.nodeKey === 'cross_review') return;

  if (agentOverride.backend) task.input.backend = agentOverride.backend;
  if (agentOverride.model) task.input.model = agentOverride.model;
}

export interface OrchestratorTaskView {
  id: string;
  orgId: string;
  runId: string;
  nodeKey: string;
  generation: number;
  kind: TaskKind;
  state: TaskState;
  input: Record<string, unknown>;
  output?: Record<string, unknown>;
  failureCode: string | null;
  leaseEpoch: number;
  leaseOwner: string | null;
  attemptNo: number;
  maxAttempts: number;
}

function mapPgRunToView(r: RunRow): OrchestratorRunView {
  const policy = r.policySnapshot ?? {};
  const runKind = policy.runKind === 'spec_authoring' ? 'spec_authoring' : 'implementation';
  return {
    id: r.id,
    orgId: r.orgId,
    projectId: r.projectId,
    specId: runKind === 'spec_authoring' ? '' : r.specId,
    runKind,
    issueIntakeId: typeof policy.issueIntakeId === 'string' ? policy.issueIntakeId : undefined,
    specChangeKey: typeof policy.specChangeKey === 'string' ? policy.specChangeKey : r.requestKey,
    templateId: r.templateId,
    requestKey: r.requestKey,
    inputSha: r.inputSha,
    targetRef: r.targetRef,
    sourceRef: r.sourceRef ?? buildCandidateBranchRef('org', r.id, r.generation),
    baseSha: r.baseSha,
    headSha: r.headSha,
    diffSha: r.diffSha ?? null,
    generation: r.generation,
    state: r.state,
    reworkLeft: r.reworkLeft,
    deadlineAt: r.deadlineAt,
    createdAt: r.createdAt,
    initiatedBy: typeof policy.initiatedBy === 'string' ? policy.initiatedBy : undefined,
  };
}

function mapPgTaskToView(t: TaskRow): OrchestratorTaskView {
  return {
    id: t.id,
    orgId: t.orgId,
    runId: t.runId,
    nodeKey: t.nodeKey,
    generation: t.generation,
    kind: t.kind,
    state: t.state,
    input: t.input,
    output: t.output ?? undefined,
    failureCode: t.failureCode,
    leaseEpoch: t.leaseEpoch,
    leaseOwner: t.leaseOwner,
    attemptNo: t.attemptNo,
    maxAttempts: t.maxAttempts,
  };
}

function mapMemRunToView(r: ScheduledRun & IssueRunLineage): OrchestratorRunView {
  return {
    id: r.id,
    orgId: r.orgId,
    projectId: r.projectId,
    specId: r.specId,
    runKind: r.runKind ?? 'implementation',
    issueIntakeId: r.issueIntakeId,
    specChangeKey: r.specChangeKey,
    templateId: r.templateId,
    requestKey: r.requestKey,
    inputSha: r.inputSha,
    targetRef: r.targetRef,
    sourceRef: r.sourceRef,
    baseSha: r.baseSha,
    headSha: r.headSha,
    diffSha: r.diffSha,
    generation: r.generation,
    state: r.state,
    reworkLeft: r.reworkLeft,
    deadlineAt: new Date(r.deadlineAtMs).toISOString(),
    createdAt: r.createdAt,
  };
}

function mapMemTaskToView(t: ScheduledTask): OrchestratorTaskView {
  return {
    id: t.id,
    orgId: t.orgId,
    runId: t.runId,
    nodeKey: t.nodeKey,
    generation: t.generation,
    kind: t.kind,
    state: t.state,
    input: t.input,
    output: t.output,
    failureCode: t.failureCode,
    leaseEpoch: t.leaseEpoch,
    leaseOwner: t.leaseOwner,
    attemptNo: t.attemptNo,
    maxAttempts: t.maxAttempts,
  };
}

/**
 * Unified async orchestration store that delegates to PostgreSQL (PgOrchestrationRepository)
 * when DATABASE_URL/pool is configured, and falls back to in-memory DagSchedulerEngine in unit tests.
 */
export class ControlPlaneOrchestrator {
  private readonly seededOrgs = new Set<string>();
  private readonly waveBatches = new Map<
    string,
    { orgId: string; waveRuns: Map<number, string[]>; activeWave: number }
  >();

  constructor(
    private readonly mem: DagSchedulerEngine,
    private readonly pgRepo: PgOrchestrationRepository | null,
    private readonly builtinWorkflows: WorkflowDefinition[],
  ) {}

  get isPostgres(): boolean {
    return this.pgRepo !== null;
  }

  async ensureOrgTemplates(orgId: string): Promise<void> {
    if (this.seededOrgs.has(orgId)) return;
    this.seededOrgs.add(orgId);
    if (this.pgRepo) {
      await this.pgRepo.upsertOrgAndDefaultQuota(orgId, `org-${orgId.slice(0, 8)}`);
      for (const wf of this.builtinWorkflows) {
        const compiled = validateAndCompileWorkflow(wf);
        await this.pgRepo.upsertWorkflowTemplate({
          orgId,
          id: crypto.randomUUID(),
          slug: compiled.definition.slug,
          version: compiled.definition.version,
          definition: compiled.definition,
          definitionSha: compiled.definitionSha,
        });
      }
      return;
    }
    for (const wf of this.builtinWorkflows) {
      if (!this.mem.getTemplateBySlug(orgId, wf.slug)) {
        this.mem.registerTemplate(orgId, wf);
      }
    }
  }

  async listTemplates(orgId: string): Promise<OrchestratorTemplateView[]> {
    await this.ensureOrgTemplates(orgId);
    if (this.pgRepo) {
      const rows = await this.pgRepo.listWorkflowTemplates(orgId);
      return rows.map((r) => {
        const compiled = validateAndCompileWorkflow(r.definition);
        return {
          id: r.id,
          orgId: r.orgId,
          slug: r.slug,
          version: r.version,
          definition: compiled.definition,
          definitionSha: r.definitionSha,
          compiled,
        };
      });
    }
    return this.mem.listTemplates(orgId).map((t) => ({
      ...t,
      compiled: validateAndCompileWorkflow(t.definition),
    }));
  }

  async registerTemplate(orgId: string, raw: unknown): Promise<OrchestratorTemplateView> {
    await this.ensureOrgTemplates(orgId);
    const compiled = validateAndCompileWorkflow(raw);
    if (this.pgRepo) {
      const saved = await this.pgRepo.upsertWorkflowTemplate({
        orgId,
        id: crypto.randomUUID(),
        slug: compiled.definition.slug,
        version: compiled.definition.version,
        definition: compiled.definition,
        definitionSha: compiled.definitionSha,
      });
      return {
        id: saved.id,
        orgId,
        slug: saved.slug,
        version: saved.version,
        definition: compiled.definition,
        definitionSha: saved.definitionSha,
        compiled,
      };
    }
    const created = this.mem.registerTemplate(orgId, raw);
    return { ...created, compiled };
  }

  async findTemplate(
    orgId: string,
    selector: { templateId?: string; templateSlug?: string },
  ): Promise<OrchestratorTemplateView | null> {
    const all = await this.listTemplates(orgId);
    if (selector.templateId) {
      return all.find((t) => t.id === selector.templateId) ?? null;
    }
    const slug = selector.templateSlug ?? 'standard-feature';
    return all.find((t) => t.slug === slug) ?? null;
  }

  async createRun(input: {
    orgId: string;
    projectId: string;
    specId: string;
    runKind?: 'implementation' | 'spec_authoring';
    issueIntakeId?: string;
    specChangeKey: string;
    specBundleSha: string;
    template: OrchestratorTemplateView;
    requestKey: string;
    targetRef: string;
    baseSha: string;
    initiatedBy?: string;
    waveBlocked?: { batchId: string; waveIndex: number };
    waveMeta?: { batchId: string; waveIndex: number; blocked: boolean };
    specMeta?: {
      title?: string;
      targetPaths?: string[];
      verificationCommands?: string[];
    };
    agentOverride?: {
      backend?: string;
      model?: string;
      reviewerModel?: string;
    };
  }): Promise<{ created: boolean; run: OrchestratorRunView }> {
    const runKind = input.runKind ?? 'implementation';
    if (runKind === 'spec_authoring' && !input.issueIntakeId) {
      throw new Error('spec_authoring run requires issueIntakeId');
    }
    const waveMeta =
      input.waveMeta ??
      (input.waveBlocked
        ? { batchId: input.waveBlocked.batchId, waveIndex: input.waveBlocked.waveIndex, blocked: true }
        : undefined);
    if (!this.pgRepo) {
      const res = this.mem.createRun({
        orgId: input.orgId,
        projectId: input.projectId,
        specId: input.specId,
        specChangeKey: input.specChangeKey,
        specBundleSha: input.specBundleSha,
        templateId: input.template.id,
        requestKey: input.requestKey,
        targetRef: input.targetRef,
        baseSha: input.baseSha,
      });
      const memRun = res.run as ScheduledRun & IssueRunLineage;
      memRun.runKind = runKind;
      memRun.issueIntakeId = input.issueIntakeId;
      if (res.created && (input.specMeta || input.agentOverride)) {
        const memDetail = this.mem.getRun(input.orgId, res.run.id);
        if (memDetail) {
          const roleByNodeKey = new Map(
            input.template.definition.nodes.map((node) => [node.key, node.role]),
          );
          for (const t of memDetail.tasks) {
            const templateRole = roleByNodeKey.get(t.nodeKey);
            if (templateRole !== undefined) {
              t.input.role = templateRole;
            }
            const taskRole = (t.input as { role?: string }).role;
            if (t.kind === 'agent') {
              if (input.specMeta?.title) t.input.specTitle = input.specMeta.title;
              if (input.specMeta?.targetPaths?.length) t.input.targetPaths = input.specMeta.targetPaths;
              applyAgentOverride(t, input.agentOverride);
            } else if (
              t.kind === 'script' &&
              (taskRole === undefined || taskRole === 'verify') &&
              input.specMeta?.verificationCommands?.length
            ) {
              t.input.commands = input.specMeta.verificationCommands;
            }
          }
        }
      }
      if (waveMeta?.blocked && res.created) {
        this.mem.holdRunForWave(
          input.orgId,
          res.run.id,
          waveMeta.batchId,
          waveMeta.waveIndex,
        );
      }
      return {
        created: res.created,
        run: { ...mapMemRunToView(memRun), initiatedBy: input.initiatedBy },
      };
    }

    const runId = crypto.randomUUID();
    const inputSha = crypto
      .createHash('sha256')
      .update(
        JSON.stringify({
          specId: input.specId,
          runKind,
          issueIntakeId: input.issueIntakeId,
          specBundleSha: input.specBundleSha,
          templateId: input.template.id,
          templateSha: input.template.definitionSha,
          targetRef: input.targetRef,
          baseSha: input.baseSha,
        }),
      )
      .digest('hex');

    const nowIso = new Date().toISOString();
    const deadlineAt = new Date(Date.now() + 3600 * 1000).toISOString();
    const sourceRef = buildCandidateBranchRef('org', runId, 1);

    // Aggregate workflow-level allowedWriteGlobs / immutablePaths onto script verifiers (011 anti-cheating fix!)
    const workflowAllowedWriteGlobs = input.template.definition.nodes.flatMap(
      (n) => n.allowedWriteGlobs ?? [],
    );
    const workflowImmutablePaths = input.template.definition.nodes.flatMap(
      (n) => n.immutablePaths ?? [],
    );

    const entrySet = new Set(input.template.compiled.entryNodeKeys);
    const taskIdByNodeKey = new Map<string, string>();
    const tasks: TaskRow[] = input.template.definition.nodes.map((node) => {
      const tid = crypto.randomUUID();
      taskIdByNodeKey.set(node.key, tid);
      const isEntry = entrySet.has(node.key);
      const isWaveBlocked = Boolean(isEntry && waveMeta?.blocked);
      const initialState: TaskState = isWaveBlocked
        ? 'blocked'
        : isEntry
          ? 'ready'
          : 'waiting';
      const enrichedInput: Record<string, unknown> = { ...(node as unknown as Record<string, unknown>) };
      if (node.kind === 'agent') {
        if (input.specMeta?.title) enrichedInput.specTitle = input.specMeta.title;
        if (input.specMeta?.targetPaths?.length) enrichedInput.targetPaths = input.specMeta.targetPaths;
        applyAgentOverride(
          {
            nodeKey: node.key,
            kind: node.kind,
            input: enrichedInput,
          },
          input.agentOverride,
        );
      }
      if (node.kind === 'script') {
        const taskRole = enrichedInput.role;
        if (
          (taskRole === undefined || taskRole === 'verify') &&
          input.specMeta?.verificationCommands?.length
        ) {
          enrichedInput.commands = input.specMeta.verificationCommands;
        }
        if (workflowAllowedWriteGlobs.length > 0 && !node.allowedWriteGlobs?.length) {
          enrichedInput.allowedWriteGlobs = [...new Set(workflowAllowedWriteGlobs)];
        }
        if (workflowImmutablePaths.length > 0) {
          enrichedInput.immutablePaths = [...new Set([...(node.immutablePaths ?? []), ...workflowImmutablePaths])];
        }
      }
      return {
        orgId: input.orgId,
        runId,
        id: tid,
        nodeKey: node.key,
        generation: 1,
        kind: node.kind,
        state: initialState,
        input: enrichedInput,
        output: null,
        failureCode:
          isWaveBlocked && waveMeta
            ? `wave_barrier:${waveMeta.batchId}:w${waveMeta.waveIndex}`
            : null,
        availableAt: nowIso,
        leaseEpoch: 0,
        leaseOwner: null,
        leaseUntil: null,
        attemptNo: 0,
        maxAttempts: 3,
      };
    });

    const edges = input.template.definition.edges.map((e) => ({
      orgId: input.orgId,
      runId,
      fromTask: taskIdByNodeKey.get(e.from)!,
      toTask: taskIdByNodeKey.get(e.to)!,
      kind: e.kind,
      maxLoops: e.maxLoops,
      loopsUsed: 0,
    }));

    const res = await this.pgRepo.createRunWithGraph(
      input.orgId,
      {
        orgId: input.orgId,
        id: runId,
        projectId: input.projectId,
        specId: input.specId,
        templateId: input.template.id,
        requestKey: input.requestKey,
        inputSha,
        targetRef: input.targetRef,
        sourceRef,
        baseSha: input.baseSha,
        headSha: null,
        diffSha: null,
        generation: 1,
        state: 'queued',
        policySnapshot: {
          specChangeKey: input.specChangeKey,
          runKind,
          issueIntakeId: input.issueIntakeId ?? null,
          initiatedBy: input.initiatedBy ?? 'system',
          waveBatchId: waveMeta?.batchId ?? null,
          waveIndex: waveMeta?.waveIndex ?? 1,
        },
        reworkLeft: 2,
        deadlineAt,
        createdAt: nowIso,
      },
      tasks,
      edges,
    );
    return { created: res.created, run: mapPgRunToView(res.run) };
  }

  registerBatchWaves(orgId: string, batchId: string, waveRuns: Map<number, string[]>): void {
    this.waveBatches.set(batchId, { orgId, waveRuns, activeWave: 1 });
  }

  async onRunMergedReleaseNextWave(orgId: string, mergedRunId: string): Promise<string[]> {
    if (this.pgRepo) {
      return this.pgRepo.releaseNextWaveOnRunMerged(orgId, mergedRunId);
    }
    const released: string[] = [];
    for (const [batchId, batch] of this.waveBatches.entries()) {
      if (batch.orgId !== orgId) continue;
      const currentWaveRuns = batch.waveRuns.get(batch.activeWave) ?? [];
      if (!currentWaveRuns.includes(mergedRunId)) continue;
      const nextWave = batch.activeWave + 1;
      const nextRuns = batch.waveRuns.get(nextWave);
      if (!nextRuns || nextRuns.length === 0) continue;
      batch.activeWave = nextWave;
      released.push(...this.mem.releaseWaveBarrier(orgId, batchId, nextWave));
    }
    return released;
  }

  async listRuns(orgId: string): Promise<OrchestratorRunView[]> {
    if (this.pgRepo) {
      const rows = await this.pgRepo.listRuns(orgId);
      return rows.map(mapPgRunToView);
    }
    return this.mem.listRuns(orgId).map(mapMemRunToView);
  }

  async getRun(
    orgId: string,
    runId: string,
  ): Promise<{ run: OrchestratorRunView; tasks: OrchestratorTaskView[] } | null> {
    if (this.pgRepo) {
      const detail = await this.pgRepo.getRunDetail(orgId, runId);
      if (!detail) return null;
      return {
        run: mapPgRunToView(detail.run),
        tasks: detail.tasks.map(mapPgTaskToView),
      };
    }
    const detail = this.mem.getRun(orgId, runId);
    if (!detail) return null;
    return {
      run: mapMemRunToView(detail.run),
      tasks: detail.tasks.map(mapMemTaskToView),
    };
  }

  async claimNextTask(input: {
    orgId?: string;
    workerId: string;
    leaseSeconds?: number;
  }): Promise<{ run: OrchestratorRunView; task: OrchestratorTaskView } | null> {
    if (this.pgRepo) {
      const claimed = await this.pgRepo.claimNextTaskAcrossOrgs(
        input.workerId,
        input.leaseSeconds ?? 60,
        input.orgId,
      );
      if (!claimed) return null;
      return { run: mapPgRunToView(claimed.run), task: mapPgTaskToView(claimed.task) };
    }
    const claimed: ClaimedTaskEnvelope | null = this.mem.claimNextTask(input);
    if (!claimed) return null;
    return { run: mapMemRunToView(claimed.run), task: mapMemTaskToView(claimed.task) };
  }

  async claimSpecificSystemTask(input: {
    orgId: string;
    runId: string;
    taskId: string;
    workerId: string;
    leaseSeconds?: number;
  }): Promise<{ run: OrchestratorRunView; task: OrchestratorTaskView } | null> {
    if (this.pgRepo) {
      const claimed = await this.pgRepo.claimSpecificSystemTask(
        input.orgId,
        input.runId,
        input.taskId,
        input.workerId,
        input.leaseSeconds ?? 60,
      );
      if (!claimed) return null;
      return { run: mapPgRunToView(claimed.run), task: mapPgTaskToView(claimed.task) };
    }
    const claimed = this.mem.claimSpecificTask(input);
    if (!claimed) return null;
    return { run: mapMemRunToView(claimed.run), task: mapMemTaskToView(claimed.task) };
  }

  async heartbeatLease(input: {
    orgId: string;
    runId: string;
    taskId: string;
    generation: number;
    leaseEpoch: number;
    leaseOwner: string;
    leaseSeconds?: number;
  }): Promise<{ ok: true } | { ok: false; reason: string }> {
    if (this.pgRepo) {
      const ok = await this.pgRepo.renewLeaseFenced(input);
      return ok ? { ok: true } : { ok: false, reason: 'lease_fencing_rejected' };
    }
    const res = this.mem.heartbeatLease(input);
    return res.ok ? { ok: true } : res;
  }

  async completeTask(input: {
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
  }): Promise<{ ok: true; run: OrchestratorRunView; action: string } | { ok: false; reason: string }> {
    if (this.pgRepo) {
      const res = await this.pgRepo.completeTaskFenced(input);
      if (!res.ok) return res;
      return { ok: true, run: mapPgRunToView(res.run), action: res.action };
    }
    const res = this.mem.completeTask(input);
    if (!res.ok) return res;
    return { ok: true, run: mapMemRunToView(res.run), action: res.action };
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
  }): Promise<{ ok: true; run: OrchestratorRunView } | { ok: false; reason: string }> {
    if (this.pgRepo) {
      const res = await this.pgRepo.resolveHumanGate(input);
      if (!res.ok) return res;
      return { ok: true, run: mapPgRunToView(res.run) };
    }
    const res = this.mem.resolveHumanGate(input);
    if (!res.ok) return res;
    return { ok: true, run: mapMemRunToView(res.run) };
  }

  async cancelRun(
    orgId: string,
    runId: string,
    reason?: string,
  ): Promise<{ ok: true; run: OrchestratorRunView } | { ok: false; reason: string }> {
    if (this.pgRepo) {
      const r = await this.pgRepo.cancelRun(orgId, runId, reason);
      return r ? { ok: true, run: mapPgRunToView(r) } : { ok: false, reason: 'cannot_cancel_run' };
    }
    const res = this.mem.cancelRun(orgId, runId, reason);
    return res.ok ? { ok: true, run: mapMemRunToView(res.run) } : res;
  }

  async retryRun(
    orgId: string,
    runId: string,
  ): Promise<{ ok: true; run: OrchestratorRunView } | { ok: false; reason: string }> {
    if (this.pgRepo) {
      const r = await this.pgRepo.rebaseOrRetryRun(orgId, runId);
      return r ? { ok: true, run: mapPgRunToView(r.run) } : { ok: false, reason: 'run_not_found' };
    }
    const res = this.mem.retryRun(orgId, runId);
    return res.ok ? { ok: true, run: mapMemRunToView(res.run) } : res;
  }

  async rebaseRun(
    orgId: string,
    runId: string,
    newBaseSha: string,
  ): Promise<{ ok: true; run: OrchestratorRunView; previousGeneration: number } | { ok: false; reason: string }> {
    if (this.pgRepo) {
      const r = await this.pgRepo.rebaseOrRetryRun(orgId, runId, newBaseSha);
      return r
        ? { ok: true, run: mapPgRunToView(r.run), previousGeneration: r.previousGeneration }
        : { ok: false, reason: 'run_not_found' };
    }
    const res = this.mem.rebaseRunGeneration(orgId, runId, newBaseSha);
    return res.ok
      ? { ok: true, run: mapMemRunToView(res.run), previousGeneration: res.previousGeneration }
      : res;
  }

  async reapExpiredLeases(): Promise<{ reapedTaskIds: string[]; pgReaped: number }> {
    const inMem = this.mem.reapExpiredLeases();
    let pgReaped = 0;
    if (this.pgRepo) {
      const orgIds = await this.pgRepo.listOrgIds().catch(() => []);
      for (const oid of orgIds) {
        pgReaped += await this.pgRepo.reapExpiredLeasesPaginated(oid).catch(() => 0);
      }
    }
    return { reapedTaskIds: inMem.reapedTaskIds, pgReaped };
  }
}
