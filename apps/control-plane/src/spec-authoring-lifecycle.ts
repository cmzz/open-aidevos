import crypto from 'node:crypto';
import type {
  AttestationPayload,
  ForgeIssueComment,
  ForgeKind,
  GitForgeAdapter,
} from '@aidevos-open/contracts';
import type {
  IssueIntakePhase,
  IssueIntakeRow,
  IssueIntakeTriageStateUpdate,
  TransitionIssueIntakePhaseInput,
} from '@aidevos-open/db';
import {
  buildUntrustedIssueSnapshot,
  renderTriageCard,
  shouldHardStopBeforeAuthoring,
  triageMarkerKey,
  type TriageReport,
} from '@aidevos-open/issue-intake';
import type {
  ControlPlaneOrchestrator,
  OrchestratorRunView,
  OrchestratorTaskView,
} from './orchestrator-store.js';
import type {
  StoredEvidenceRecord,
  StoredPullRequest,
  TrustedEvidenceAndPublisher,
} from './publisher-service.js';

export type SpecAuthoringIssueIntakePhase = IssueIntakePhase;

export interface SpecAuthoringIssueSnapshot {
  issueNumber: string;
  title: string;
  issueUrl: string;
  body: string;
  labels: string[];
  comments: ForgeIssueComment[];
  hiddenCommentsStripped?: boolean;
  secretsRedacted?: boolean;
  truncated?: boolean;
  byteLength?: number;
  snapshotSha?: string;
}

export interface SpecAuthoringProject {
  forgeKind: ForgeKind;
  forgeInstance: string;
  forgeRepoId: string;
}

export interface CaptureSanitizedIssueSnapshotInput {
  intake: SpecAuthoringIssueIntakeRow;
  project: SpecAuthoringProject;
  adapter: GitForgeAdapter;
}

export interface SpecAuthoringClaim {
  run: {
    specChangeKey: string;
  };
}

export interface SpecAuthoringEvidence {
  slot: string;
  payload?: Record<string, unknown>;
}

export interface EnrichSpecAuthoringClaimContextInput {
  claimed: SpecAuthoringClaim;
  intake: SpecAuthoringIssueIntakeRow;
  evidence: readonly SpecAuthoringEvidence[];
  existingChangeKeys: readonly string[];
}

export interface EnrichedSpecAuthoringClaimContext {
  issueSnapshot: SpecAuthoringIssueSnapshot;
  triageReport?: unknown;
  upstreamOutputs?: {
    investigate: unknown;
  };
  existingChangeKeysForLint: string[];
  pinnedUpstreamRefs?: Array<Record<string, unknown>>;
}

export interface SpecAuthoringRunDetail {
  run: Pick<
    OrchestratorRunView,
    | 'id'
    | 'orgId'
    | 'projectId'
    | 'runKind'
    | 'issueIntakeId'
    | 'specChangeKey'
    | 'templateId'
    | 'inputSha'
    | 'targetRef'
    | 'baseSha'
    | 'headSha'
    | 'diffSha'
    | 'generation'
  >;
  tasks: readonly Pick<
    OrchestratorTaskView,
    'id' | 'nodeKey' | 'kind' | 'state' | 'generation' | 'leaseEpoch' | 'input'
  >[];
}

export interface SpecAuthoringIssueIntakeRepository {
  getIntake(orgId: string, intakeId: string): Promise<SpecAuthoringIssueIntakeRow | null>;
  updateTriageState(
    input: IssueIntakeTriageStateUpdate,
  ): Promise<SpecAuthoringIssueIntakeRow | null>;
  transitionPhase(
    input: TransitionIssueIntakePhaseInput,
  ): Promise<SpecAuthoringIssueIntakeRow | null>;
}

export type SpecAuthoringIssueIntakeRow = IssueIntakeRow;

export type SpecAuthoringOrchestrator = Pick<
  ControlPlaneOrchestrator,
  'claimSpecificSystemTask' | 'completeTask'
>;

export type SpecAuthoringPublisher = Pick<
  TrustedEvidenceAndPublisher,
  'listEvidenceDurable' | 'signAndStoreAttestation' | 'publishIdempotently'
>;

export interface ExecuteSpecAuthoringSystemTaskInput {
  orchestrator: SpecAuthoringOrchestrator;
  publisher: SpecAuthoringPublisher;
  issueIntakeRepository: SpecAuthoringIssueIntakeRepository;
  adapter: GitForgeAdapter;
  project: SpecAuthoringProject;
  detail: SpecAuthoringRunDetail;
  completedTaskOutput?: Record<string, unknown>;
  appendAudit: (input: {
    orgId: string;
    runId: string;
    eventKey: string;
    eventType: string;
    actorSubject: string;
    payload: Record<string, unknown>;
  }) => unknown;
  emitOrgEvent: (
    orgId: string,
    type: string,
    payload: Record<string, unknown>,
  ) => unknown;
  systemTaskOwner?: string;
}

export type SpecAuthoringSystemTaskResult =
  | { handled: false }
  | {
      handled: true;
      action:
        | 'hard_stopped'
        | 'unlocked_author_spec'
        | 'triage_posted'
        | 'missing_triage_report'
        | 'spec_pr_publish_precondition_failed'
        | 'spec_pr_published'
        | 'lifecycle_failed';
      pullRequest?: StoredPullRequest;
    };

export interface SpecAuthoringAttestationPayload extends AttestationPayload {
  specChangeKey: string;
}

const DEFAULT_SYSTEM_TASK_OWNER = 'control-plane-publisher';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isIssueSnapshot(value: unknown): value is SpecAuthoringIssueSnapshot {
  if (!isRecord(value)) {
    return false;
  }
  return (
    typeof value.issueNumber === 'string' &&
    typeof value.title === 'string' &&
    typeof value.issueUrl === 'string' &&
    typeof value.body === 'string' &&
    Array.isArray(value.labels) &&
    value.labels.every((label) => typeof label === 'string') &&
    Array.isArray(value.comments)
  );
}

function isTriageCitation(value: unknown): boolean {
  if (typeof value === 'string') {
    return value.trim().length > 0;
  }
  if (!isRecord(value)) {
    return false;
  }
  const line = value.line;
  return (
    typeof line === 'number' &&
    Number.isFinite(line) &&
    ((typeof value.path === 'string' && value.path.length > 0) ||
      (typeof value.file === 'string' && value.file.length > 0))
  );
}

function isTriageCitationList(value: unknown): boolean {
  return Array.isArray(value) && value.every(isTriageCitation);
}

function isQuestionList(value: unknown): boolean {
  return Array.isArray(value) && value.every((question) => typeof question === 'string');
}

function sanitizeSnapshotText(value: string): string {
  return value
    .replace(/<!--[\s\S]*?(?:-->|$)/g, '')
    .replace(/ghp_[A-Za-z0-9_]+/g, '[REDACTED]')
    .replace(/github_pat_[A-Za-z0-9_]+/g, '[REDACTED]')
    .replace(/glpat-[A-Za-z0-9_-]+/g, '[REDACTED]')
    .replace(/sk-[A-Za-z0-9_-]+/g, '[REDACTED]')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/g, '[REDACTED]');
}

function minimalIssueSnapshot(input: {
  issueNumber: string;
  title: string;
  issueUrl: string | null;
}): SpecAuthoringIssueSnapshot {
  return {
    issueNumber: input.issueNumber,
    title: input.title,
    issueUrl: input.issueUrl ?? '',
    body: '',
    labels: [],
    comments: [],
  };
}

function parseTriageReport(value: unknown): TriageReport | null {
  if (!isRecord(value)) {
    return null;
  }
  const classifications = new Set(['bug', 'feature', 'docs', 'question', 'duplicate']);
  const confidences = new Set(['HIGH', 'MEDIUM', 'LOW']);
  if (
    typeof value.baseSha !== 'string' ||
    typeof value.classification !== 'string' ||
    typeof value.confidence !== 'string' ||
    !classifications.has(value.classification) ||
    !confidences.has(value.confidence)
  ) {
    return null;
  }
  if (
    (value.issueNumber !== undefined &&
      typeof value.issueNumber !== 'string' &&
      typeof value.issueNumber !== 'number') ||
    (value.title !== undefined && typeof value.title !== 'string') ||
    (value.summary !== undefined && typeof value.summary !== 'string') ||
    (value.citations !== undefined && !isTriageCitationList(value.citations)) ||
    (value.codebaseCitations !== undefined &&
      !isTriageCitationList(value.codebaseCitations)) ||
    (value.groundedCitations !== undefined &&
      !isTriageCitationList(value.groundedCitations)) ||
    (value.clarifyingQuestions !== undefined &&
      !isQuestionList(value.clarifyingQuestions)) ||
    (value.questions !== undefined && !isQuestionList(value.questions))
  ) {
    return null;
  }
  return value as TriageReport;
}

function resolveTriageReport(input: {
  completedTaskOutput?: Record<string, unknown>;
  evidence: readonly SpecAuthoringEvidence[];
  intake: SpecAuthoringIssueIntakeRow;
}): TriageReport | null {
  const candidates: unknown[] = [
    input.completedTaskOutput?.triageReport,
    ...input.evidence
      .filter((evidence) => evidence.slot === 'review-investigate')
      .map((evidence) => evidence.payload?.triageReport),
    input.intake.metadata.triageReport,
  ];
  for (const candidate of candidates) {
    const report = parseTriageReport(candidate);
    if (report) {
      return report;
    }
  }
  return null;
}

export async function captureSanitizedIssueSnapshot(
  input: CaptureSanitizedIssueSnapshotInput,
): Promise<SpecAuthoringIssueSnapshot> {
  const stored = input.intake.metadata.issueSnapshot;
  if (isIssueSnapshot(stored)) {
    return stored;
  }
  const fallback = minimalIssueSnapshot(input.intake);
  if (input.intake.sourceKind !== 'forge_issue' || !input.adapter.readIssue) {
    return fallback;
  }

  try {
    const repo = {
      forgeKind: input.project.forgeKind,
      instance: input.project.forgeInstance,
      id: input.project.forgeRepoId,
    };
    const issue = await input.adapter.readIssue(repo, input.intake.issueNumber);
    const comments = input.adapter.listIssueComments
      ? await input.adapter.listIssueComments(repo, input.intake.issueNumber)
      : [];
    const snapshot = buildUntrustedIssueSnapshot({ issue, comments });
    return {
      issueNumber: snapshot.issueNumber,
      title: snapshot.title,
      issueUrl: sanitizeSnapshotText(issue.url),
      body: snapshot.body,
      labels: issue.labels.map(sanitizeSnapshotText),
      comments: snapshot.comments,
      hiddenCommentsStripped: snapshot.hiddenCommentsStripped,
      secretsRedacted: snapshot.secretsRedacted,
      truncated: snapshot.truncated,
      byteLength: snapshot.byteLength,
      snapshotSha: snapshot.snapshotSha,
    };
  } catch {
    return fallback;
  }
}

export function enrichSpecAuthoringClaimContext(
  input: EnrichSpecAuthoringClaimContextInput,
): EnrichedSpecAuthoringClaimContext {
  const stored = input.intake.metadata.issueSnapshot;
  const baseSnapshot = isIssueSnapshot(stored)
    ? stored
    : minimalIssueSnapshot(input.intake);
  const requirementSnapshotBody = input.intake.metadata.requirementSnapshotBody;
  const issueSnapshot = typeof requirementSnapshotBody === 'string'
    ? { ...baseSnapshot, body: sanitizeSnapshotText(requirementSnapshotBody) }
    : baseSnapshot;
  const pinnedUpstreamRefs = input.intake.metadata.pinnedUpstreamRefs;
  const triageCandidate = [
    ...input.evidence
      .filter((evidence) => evidence.slot === 'review-investigate')
      .map((evidence) => evidence.payload?.triageReport),
    input.intake.metadata.triageReport,
  ].find((candidate) => candidate !== undefined && candidate !== null);
  const existingChangeKeysForLint = input.existingChangeKeys.filter(
    (changeKey) => changeKey !== input.claimed.run.specChangeKey,
  );

  return {
    issueSnapshot,
    ...(Array.isArray(pinnedUpstreamRefs)
      ? { pinnedUpstreamRefs: pinnedUpstreamRefs.filter(isRecord).map((pin) => ({ ...pin })) }
      : {}),
    ...(triageCandidate === undefined ? {} : { triageReport: triageCandidate }),
    ...(triageCandidate === undefined
      ? {}
      : { upstreamOutputs: { investigate: triageCandidate } }),
    existingChangeKeysForLint,
  };
}

function findReadySystemTask(
  detail: SpecAuthoringRunDetail,
  nodeKey: 'post_triage' | 'publish_spec_pr',
): SpecAuthoringRunDetail['tasks'][number] | null {
  return (
    detail.tasks.find(
      (task) =>
        task.nodeKey === nodeKey &&
        task.kind === 'system' &&
        task.state === 'ready',
    ) ?? null
  );
}

async function completeTaskOrThrow(
  input: ExecuteSpecAuthoringSystemTaskInput,
  task: Pick<OrchestratorTaskView, 'id' | 'generation' | 'leaseEpoch'>,
  status: 'succeeded' | 'failed',
  failureCode?: string,
  sha?: { headSha?: string; diffSha?: string },
): Promise<void> {
  const owner = input.systemTaskOwner ?? DEFAULT_SYSTEM_TASK_OWNER;
  const result = await input.orchestrator.completeTask({
    orgId: input.detail.run.orgId,
    runId: input.detail.run.id,
    taskId: task.id,
    generation: task.generation,
    leaseEpoch: task.leaseEpoch,
    leaseOwner: owner,
    status,
    ...(failureCode === undefined ? {} : { failureCode }),
    ...(sha?.headSha === undefined ? {} : { headSha: sha.headSha }),
    ...(sha?.diffSha === undefined ? {} : { diffSha: sha.diffSha }),
  });
  if (!result.ok) {
    throw new Error(`Spec authoring task completion rejected: ${result.reason}`);
  }
}

function appendLifecycleAudit(
  input: ExecuteSpecAuthoringSystemTaskInput,
  eventType: string,
  payload: Record<string, unknown>,
): void {
  const owner = input.systemTaskOwner ?? DEFAULT_SYSTEM_TASK_OWNER;
  input.appendAudit({
    orgId: input.detail.run.orgId,
    runId: input.detail.run.id,
    eventKey: `${eventType}:${input.detail.run.id}:${input.detail.run.generation}`,
    eventType,
    actorSubject: owner,
    payload,
  });
}

function emitLifecycleEvent(
  input: ExecuteSpecAuthoringSystemTaskInput,
  type: string,
  payload: Record<string, unknown>,
): void {
  input.emitOrgEvent(input.detail.run.orgId, type, payload);
}

export async function executeSpecAuthoringSystemTask(
  input: ExecuteSpecAuthoringSystemTaskInput,
): Promise<SpecAuthoringSystemTaskResult> {
  if (input.detail.run.runKind !== 'spec_authoring') {
    return { handled: false };
  }
  const nodeKey =
    findReadySystemTask(input.detail, 'post_triage')?.nodeKey === 'post_triage'
      ? 'post_triage'
      : findReadySystemTask(input.detail, 'publish_spec_pr')?.nodeKey === 'publish_spec_pr'
        ? 'publish_spec_pr'
        : null;
  if (!nodeKey) {
    return { handled: false };
  }
  const readyTask = findReadySystemTask(input.detail, nodeKey);
  if (!readyTask) {
    return { handled: false };
  }
  const owner = input.systemTaskOwner ?? DEFAULT_SYSTEM_TASK_OWNER;
  const claimed = await input.orchestrator.claimSpecificSystemTask({
    orgId: input.detail.run.orgId,
    runId: input.detail.run.id,
    taskId: readyTask.id,
    workerId: owner,
  });
  if (
    !claimed ||
    claimed.task.id !== readyTask.id ||
    claimed.run.id !== input.detail.run.id ||
    claimed.task.generation !== input.detail.run.generation
  ) {
    return { handled: false };
  }

  const intakeId = input.detail.run.issueIntakeId;
  const intake = intakeId
    ? await input.issueIntakeRepository.getIntake(input.detail.run.orgId, intakeId)
    : null;
  if (!intake) {
    await completeTaskOrThrow(input, claimed.task, 'failed', 'missing_issue_intake');
    return { handled: true, action: 'lifecycle_failed' };
  }

  if (nodeKey === 'post_triage') {
    const evidence = await input.publisher.listEvidenceDurable(
      input.detail.run.orgId,
      input.detail.run.id,
      input.detail.run.generation,
    );
    const triageReport = resolveTriageReport({
      completedTaskOutput: input.completedTaskOutput,
      evidence,
      intake,
    });
    if (!triageReport) {
      await completeTaskOrThrow(input, claimed.task, 'failed', 'missing_triage_report');
      return { handled: true, action: 'missing_triage_report' };
    }

    const body = renderTriageCard(triageReport);
    const marker = triageMarkerKey(intake.issueNumber);
    let triageCommentId: string | undefined;
    if (intake.sourceKind === 'forge_issue' && input.adapter.upsertIssueComment) {
      const comment = await input.adapter.upsertIssueComment({
        repo: {
          forgeKind: input.project.forgeKind,
          instance: input.project.forgeInstance,
          id: input.project.forgeRepoId,
        },
        issueNumber: intake.issueNumber,
        markerKey: marker,
        body,
      });
      triageCommentId = comment.id;
    }

    const updated = await input.issueIntakeRepository.updateTriageState({
      orgId: intake.orgId,
      intakeId: intake.id,
      ...(triageCommentId === undefined ? {} : { triageCommentId }),
      metadata: {
        ...intake.metadata,
        triageReport,
        ...(intake.phase === 'triage_queued' ? { triageCardPosted: true } : {}),
      },
    });
    if (!updated) {
      await completeTaskOrThrow(input, claimed.task, 'failed', 'issue_intake_update_failed');
      return { handled: true, action: 'lifecycle_failed' };
    }
    appendLifecycleAudit(input, 'issue_triage_card_posted', {
      intakeId: intake.id,
      issueNumber: intake.issueNumber,
      triageCommentId: triageCommentId ?? null,
    });
    emitLifecycleEvent(input, 'issue_triage_card_posted', {
      intakeId: intake.id,
      issueNumber: intake.issueNumber,
    });

    if (shouldHardStopBeforeAuthoring(triageReport)) {
      if (intake.phase !== 'awaiting_clarification') {
        await input.issueIntakeRepository.transitionPhase({
          orgId: intake.orgId,
          intakeId: intake.id,
          expectedPhase: intake.phase,
          nextPhase: 'awaiting_clarification',
        });
      }
      await completeTaskOrThrow(
        input,
        claimed.task,
        'failed',
        'triage_hard_stop_clarification_required',
      );
      appendLifecycleAudit(input, 'issue_triage_hard_stopped', {
        intakeId: intake.id,
        issueNumber: intake.issueNumber,
        failureCode: 'triage_hard_stop_clarification_required',
      });
      emitLifecycleEvent(input, 'issue_triage_hard_stopped', {
        intakeId: intake.id,
        issueNumber: intake.issueNumber,
      });
      return { handled: true, action: 'hard_stopped' };
    }

    if (intake.phase === 'spec_authoring') {
      await completeTaskOrThrow(input, claimed.task, 'succeeded');
      return { handled: true, action: 'unlocked_author_spec' };
    }
    if (intake.phase === 'triage_queued') {
      const transitioned = await input.issueIntakeRepository.transitionPhase({
        orgId: intake.orgId,
        intakeId: intake.id,
        expectedPhase: 'triage_queued',
        nextPhase: 'awaiting_clarification',
      });
      if (!transitioned) {
        await completeTaskOrThrow(
          input,
          claimed.task,
          'failed',
          'issue_intake_phase_update_failed',
        );
        return { handled: true, action: 'lifecycle_failed' };
      }
      await completeTaskOrThrow(
        input,
        claimed.task,
        'failed',
        'awaiting_author_spec_authorization',
      );
      return { handled: true, action: 'triage_posted' };
    }
    await completeTaskOrThrow(input, claimed.task, 'failed', 'invalid_post_triage_phase');
    return { handled: true, action: 'lifecycle_failed' };
  }

  const evidence = await input.publisher.listEvidenceDurable(
    input.detail.run.orgId,
    input.detail.run.id,
    input.detail.run.generation,
  );
  const headSha = input.detail.run.headSha;
  const diffSha = input.detail.run.diffSha;
  const candidate = evidence.find(
    (record) =>
      record.kind === 'candidate' &&
      record.headSha === headSha &&
      record.diffSha === diffSha &&
      typeof record.objectUri === 'string' &&
      record.objectUri.length > 0,
  );
  const verifySpec = evidence.find(
    (record) =>
      record.kind === 'verification' &&
      record.slot === 'verify-verify_spec' &&
      record.headSha === headSha &&
      record.diffSha === diffSha &&
      record.payload?.exitCode === 0,
  );
  const publishPreconditions =
    typeof headSha === 'string' &&
    headSha.length > 0 &&
    typeof diffSha === 'string' &&
    diffSha.length > 0 &&
    Boolean(candidate) &&
    Boolean(verifySpec) &&
    intake.phase === 'spec_authoring' &&
    intake.reservedChangeKey === input.detail.run.specChangeKey &&
    /^[a-z0-9][a-z0-9-]{0,62}$/.test(intake.reservedChangeKey);
  if (!publishPreconditions || !candidate || !verifySpec || !headSha || !diffSha) {
    await completeTaskOrThrow(
      input,
      claimed.task,
      'failed',
      'spec_pr_publish_precondition_failed',
    );
    return { handled: true, action: 'spec_pr_publish_precondition_failed' };
  }

  const specChangeKey = intake.reservedChangeKey;
  const attestationPayload: SpecAuthoringAttestationPayload = {
    orgId: input.detail.run.orgId,
    projectId: input.detail.run.projectId,
    runId: input.detail.run.id,
    generation: input.detail.run.generation,
    specChangeKey,
    specDigest: candidate.objectSha,
    templateDigest: input.detail.run.inputSha,
    policyDigest: crypto
      .createHash('sha256')
      .update(`spec-authoring:${specChangeKey}:verify_spec`)
      .digest('hex'),
    baseSha: input.detail.run.baseSha,
    headSha,
    diffSha,
    candidateBundleDigest: candidate.objectSha,
    toolchainDigest: verifySpec.objectSha,
    gateReports: [
      {
        nodeKey: 'verify_spec',
        exitCode: 0,
        reportDigest: verifySpec.objectSha,
      },
    ],
    approvalEvidenceIds: [],
  };
  const { record: attestationRecord } = await input.publisher.signAndStoreAttestation({
    taskId: claimed.task.id,
    leaseEpoch: claimed.task.leaseEpoch,
    payload: attestationPayload,
  });
  const pullRequest = await input.publisher.publishIdempotently({
    orgId: input.detail.run.orgId,
    projectId: input.detail.run.projectId,
    runId: input.detail.run.id,
    generation: input.detail.run.generation,
    repo: {
      forgeKind: input.project.forgeKind,
      instance: input.project.forgeInstance,
      id: input.project.forgeRepoId,
    },
    sourceRef: `refs/heads/aidevos/spec/${specChangeKey}/g${input.detail.run.generation}`,
    targetRef: input.detail.run.targetRef,
    baseSha: input.detail.run.baseSha,
    expectedHeadSha: headSha,
    expectedDiffSha: diffSha,
    requiredGateNodeKeys: ['verify_spec'],
    requireHumanApproval: false,
    draft: true,
    title: `spec(${specChangeKey}): ${intake.title}`,
    specChangeKey,
    sourceSha: input.detail.run.baseSha,
    candidateBundleUri: candidate.objectUri,
    candidateBundleDigest: candidate.objectSha,
    attestationRecord,
    attestationPayload,
    adapter: input.adapter,
    actorSubject: owner,
  });

  const updated = await input.issueIntakeRepository.updateTriageState({
    orgId: intake.orgId,
    intakeId: intake.id,
    metadata: {
      ...intake.metadata,
      authoringReviewId: pullRequest.externalId,
      authoringHeadSha: headSha,
      specPrUrl: pullRequest.url,
      specPr: {
        reviewId: pullRequest.externalId,
        externalId: pullRequest.externalId,
        url: pullRequest.url,
        headSha,
        generation: input.detail.run.generation,
      },
    },
  });
  const transitioned = updated
    ? await input.issueIntakeRepository.transitionPhase({
        orgId: intake.orgId,
        intakeId: intake.id,
        expectedPhase: intake.phase,
        nextPhase: 'spec_pr_open',
      })
    : null;
  if (!updated || !transitioned) {
    await completeTaskOrThrow(input, claimed.task, 'failed', 'spec_pr_intake_update_failed');
    return { handled: true, action: 'lifecycle_failed' };
  }

  const triageReport = resolveTriageReport({
    completedTaskOutput: input.completedTaskOutput,
    evidence,
    intake,
  });
  if (triageReport && input.adapter.upsertIssueComment && pullRequest.url) {
    const repo = {
      forgeKind: input.project.forgeKind,
      instance: input.project.forgeInstance,
      id: input.project.forgeRepoId,
    };
    await input.adapter
      .upsertIssueComment({
        repo,
        issueNumber: intake.issueNumber,
        markerKey: triageMarkerKey(intake.issueNumber),
        body: `${renderTriageCard(triageReport)}\n\n**Draft Spec PR:** ${pullRequest.url}`,
      })
      .catch(() => undefined);
  }

  await completeTaskOrThrow(input, claimed.task, 'succeeded', undefined, {
    headSha,
    diffSha,
  });
  appendLifecycleAudit(input, 'spec_pr_published', {
    intakeId: intake.id,
    issueNumber: intake.issueNumber,
    reviewId: pullRequest.externalId,
    url: pullRequest.url,
    headSha,
    diffSha,
    generation: input.detail.run.generation,
  });
  emitLifecycleEvent(input, 'spec_pr_published', {
    intakeId: intake.id,
    runId: input.detail.run.id,
    reviewId: pullRequest.externalId,
    url: pullRequest.url,
  });
  return { handled: true, action: 'spec_pr_published', pullRequest };
}
