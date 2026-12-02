import crypto from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  DEFAULT_WORKFLOW_ISSUE_INTAKE_POLICY,
  JiraIssueTrackerAdapter,
  LinearIssueTrackerAdapter,
  evaluateTriageCapacityGuard,
  planEpicSpecDecomposition,
  reserveIssueChangeKey,
  selectIssueProfile,
  type EpicSpecDecompositionPlan,
  type IssueTrackerAdapter,
  type IssueTrackerKind,
  type TriageCapacityGuardResult,
  type WorkflowIssueIntakePolicy,
} from '@aidevos-open/issue-intake';
import type {
  IssueIntakeRepository,
  IssueIntakeRow,
} from './issue-intake-store.js';
import type {
  SpecStore,
  StoredSpecRevision,
} from './spec-sync-service.js';

export type TrackerWebhookKind = IssueTrackerKind;

export interface TrackerWebhookSecrets {
  jira?: string;
  linear?: string;
}

export interface TriageCapacityPolicy {
  tier1TriageTokenCap: number;
  tier2SpecTokenCap: number;
  dailyTriageRunCap: number;
  maxRequestsPerMinute: number;
}

export type TriageCapacityPolicyOverrides = Partial<WorkflowIssueIntakePolicy>;

export interface TrackerRouteAuditInput {
  orgId: string;
  eventKey: string;
  eventType: string;
  actorSubject: string;
  payload: Record<string, unknown>;
}

export interface RegisterTrackerRoutesOptions {
  issueIntakeRepository: IssueIntakeRepository;
  specStore: SpecStore;
  trackerWebhookSecrets?: TrackerWebhookSecrets;
  triageCapacityPolicy?: TriageCapacityPolicyOverrides;
  authMode: 'oidc' | 'dev';
  defaultOrgId?: string;
  resolveOrgId: (request: FastifyRequest) => string;
  resolveActor: (request: FastifyRequest) => string;
  appendAudit: (
    input: TrackerRouteAuditInput,
  ) => void | Promise<void>;
}

interface TrackerWebhookBody {
  orgId?: string;
  projectId?: string;
  metadata?: Record<string, unknown>;
  issue?: unknown;
  data?: unknown;
}

interface NormalizedTrackerWebhookIssue {
  externalIssueId: string;
  issueNumber: string;
  title: string;
  issueUrl: string | null;
  labels: string[];
  status: string | null;
}

interface TriageCapacityState {
  day: string;
  dailyTriageRuns: number;
  requestTimestamps: number[];
}

class TriageCapacityTracker {
  private readonly policy: TriageCapacityPolicy;
  private readonly states = new Map<string, TriageCapacityState>();

  constructor(overrides: TriageCapacityPolicyOverrides = {}) {
    this.policy = {
      tier1TriageTokenCap:
        overrides.tier1TriageTokenCap ??
        DEFAULT_WORKFLOW_ISSUE_INTAKE_POLICY.tier1TriageTokenCap,
      tier2SpecTokenCap:
        overrides.tier2SpecTokenCap ??
        DEFAULT_WORKFLOW_ISSUE_INTAKE_POLICY.tier2SpecTokenCap,
      dailyTriageRunCap:
        overrides.dailyTriageRunCap ??
        DEFAULT_WORKFLOW_ISSUE_INTAKE_POLICY.dailyTriageRunCap,
      maxRequestsPerMinute:
        overrides.maxRequestsPerMinute ??
        DEFAULT_WORKFLOW_ISSUE_INTAKE_POLICY.maxRequestsPerMinute,
    };
  }

  evaluate(orgId: string, now: number): TriageCapacityGuardResult {
    const state = this.stateFor(orgId, now);
    return evaluateTriageCapacityGuard({
      ...this.policy,
      dailyTriageRuns: state.dailyTriageRuns,
      tier1TriageTokens: 0,
      tier2SpecTokens: 0,
      requestTimestamps: state.requestTimestamps,
      now,
    });
  }

  recordRequest(orgId: string, now: number): void {
    const state = this.stateFor(orgId, now);
    state.dailyTriageRuns += 1;
    state.requestTimestamps.push(now);
    state.requestTimestamps = state.requestTimestamps.filter(
      (timestamp) => timestamp >= now - 60_000,
    );
  }

  private stateFor(orgId: string, now: number): TriageCapacityState {
    const day = new Date(now).toISOString().slice(0, 10);
    const existing = this.states.get(orgId);
    if (existing?.day === day) {
      return existing;
    }
    const created: TriageCapacityState = {
      day,
      dailyTriageRuns: 0,
      requestTimestamps: [],
    };
    this.states.set(orgId, created);
    return created;
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function unwrapBody(value: unknown): unknown {
  const record = asRecord(value);
  return record && '__parsed' in record ? record.__parsed : value;
}

function rawBodyOf(value: unknown): string {
  const record = asRecord(value);
  if (record && typeof record.__rawBody === 'string') {
    return record.__rawBody;
  }
  return JSON.stringify(value ?? {});
}

function firstString(...values: readonly unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.trim() !== '') {
      return value.trim();
    }
  }
  return undefined;
}

function firstIdentifier(...values: readonly unknown[]): string | undefined {
  for (const value of values) {
    if (
      (typeof value === 'string' && value.trim() !== '') ||
      (typeof value === 'number' && Number.isFinite(value))
    ) {
      return String(value).trim();
    }
  }
  return undefined;
}

function headerValue(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | undefined {
  const entry = Object.entries(headers).find(
    ([key]) => key.toLowerCase() === name.toLowerCase(),
  )?.[1];
  return Array.isArray(entry)
    ? firstString(...entry)
    : firstString(entry);
}

function stringList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value
      .map((entry) =>
        typeof entry === 'string'
          ? entry
          : firstString(asRecord(entry)?.name),
      )
      .filter((entry): entry is string => entry !== undefined);
  }
  const record = asRecord(value);
  return record ? stringList(record.nodes) : [];
}

function trackerWebhookPayload(value: unknown): TrackerWebhookBody {
  const payload = asRecord(unwrapBody(value));
  if (!payload) {
    throw Object.assign(new Error('Tracker webhook JSON object is required'), {
      statusCode: 400,
      code: 'TRACKER_WEBHOOK_PAYLOAD_INVALID',
    });
  }
  return payload as TrackerWebhookBody;
}

function resolveWebhookOrgId(
  payload: TrackerWebhookBody,
  request: FastifyRequest,
  authMode: 'oidc' | 'dev',
  defaultOrgId: string | undefined,
): string | undefined {
  const payloadRecord = asRecord(payload);
  const nestedOrg = asRecord(payloadRecord?.org);
  const signedOrgId = firstString(
    payloadRecord?.orgId,
    payloadRecord?.org_id,
    nestedOrg?.id,
  );
  if (signedOrgId) {
    return signedOrgId;
  }
  if (authMode !== 'dev') {
    return undefined;
  }
  return headerValue(request.headers, 'x-org-id') ?? defaultOrgId;
}

function resolveWebhookProjectId(
  payload: TrackerWebhookBody,
  request: FastifyRequest,
  authMode: 'oidc' | 'dev',
): string | undefined {
  const payloadRecord = asRecord(payload);
  const nestedProject = asRecord(payloadRecord?.project);
  const signedProjectId = firstString(
    payloadRecord?.projectId,
    payloadRecord?.project_id,
    nestedProject?.id,
  );
  if (signedProjectId) {
    return signedProjectId;
  }
  return authMode === 'dev'
    ? headerValue(request.headers, 'x-project-id')
    : undefined;
}

function normalizeTrackerIssue(
  kind: TrackerWebhookKind,
  payload: TrackerWebhookBody,
): NormalizedTrackerWebhookIssue {
  const payloadRecord = asRecord(payload);
  const data = asRecord(payloadRecord?.data);
  const nestedIssue = asRecord(data?.issue);
  const issue = asRecord(payloadRecord?.issue) ?? nestedIssue ?? data ?? payloadRecord;
  const fields = asRecord(issue?.fields);
  const id = firstIdentifier(
    issue?.id,
    issue?.externalIssueId,
    payloadRecord?.externalIssueId,
    payloadRecord?.issueId,
  );
  const issueNumber = firstIdentifier(
    issue?.key,
    issue?.identifier,
    issue?.number,
    issue?.issueNumber,
    payloadRecord?.issueNumber,
    payloadRecord?.issueKey,
    id,
  );
  const title = firstString(
    issue?.title,
    issue?.summary,
    fields?.summary,
    payloadRecord?.title,
  );
  if (!issueNumber || !title) {
    throw Object.assign(
      new Error('Tracker webhook issue id/key and title are required'),
      {
        statusCode: 400,
        code: 'TRACKER_WEBHOOK_ISSUE_INVALID',
      },
    );
  }

  return {
    externalIssueId: id ?? issueNumber,
    issueNumber,
    title,
    issueUrl: firstString(issue?.url, issue?.self, payloadRecord?.issueUrl) ?? null,
    labels: stringList(issue?.labels ?? fields?.labels ?? payloadRecord?.labels),
    status:
      firstString(
        asRecord(issue?.status)?.name,
        issue?.status,
        asRecord(issue?.state)?.name,
        issue?.state,
      ) ?? null,
  };
}

function createTrackerVerifier(
  kind: TrackerWebhookKind,
  secret: string,
): IssueTrackerAdapter {
  if (kind === 'jira') {
    return new JiraIssueTrackerAdapter({
      baseUrl: 'https://tracker-webhook-verification.invalid',
      apiToken: 'tracker-webhook-verification-only',
      webhookSecret: secret,
    });
  }
  return new LinearIssueTrackerAdapter({
    apiKey: 'tracker-webhook-verification-only',
    webhookSecret: secret,
  });
}

function retryAfterSeconds(
  result: TriageCapacityGuardResult,
  now: number,
): number {
  if (result.retryAfterSeconds !== undefined) {
    return result.retryAfterSeconds;
  }
  const nextDay = Date.UTC(
    new Date(now).getUTCFullYear(),
    new Date(now).getUTCMonth(),
    new Date(now).getUTCDate() + 1,
  );
  return Math.max(1, Math.ceil((nextDay - now) / 1_000));
}

function childTitlesFromBody(value: unknown): string[] {
  const body = asRecord(unwrapBody(value)) ?? {};
  const rawChildren =
    body.childTitles ??
    body.childSpecTitles ??
    body.childSpecs ??
    body.children ??
    body.titles;
  if (!Array.isArray(rawChildren)) {
    throw Object.assign(new Error('childTitles must be an array'), {
      statusCode: 400,
      code: 'DECOMPOSITION_CHILDREN_INVALID',
    });
  }
  return rawChildren.map((child) => {
    const title =
      typeof child === 'string' ? child : firstString(asRecord(child)?.title);
    if (!title) {
      throw Object.assign(new Error('Each child spec title must be non-empty'), {
        statusCode: 400,
        code: 'DECOMPOSITION_CHILD_TITLE_INVALID',
      });
    }
    return title;
  });
}

async function linkedFrozenSpecs(
  specStore: SpecStore,
  orgId: string,
  projectId: string,
  plan: EpicSpecDecompositionPlan,
): Promise<StoredSpecRevision[]> {
  const revisions = await specStore.listSpecRevisions(orgId, projectId, {
    latestOnly: true,
  });
  const frozenByKey = new Map(
    revisions
      .filter((revision) => revision.state === 'frozen')
      .map((revision) => [revision.changeKey, revision]),
  );
  return plan.children
    .map((child) => frozenByKey.get(child.reservedChangeKey))
    .filter((revision): revision is StoredSpecRevision => revision !== undefined);
}

function sendTrackerError(
  reply: FastifyReply,
  statusCode: number,
  code: string,
  message: string,
): FastifyReply {
  return reply.code(statusCode).send({ error: code, message });
}

export function registerTrackerRoutes(
  app: FastifyInstance,
  options: RegisterTrackerRoutesOptions,
): void {
  const capacityTracker = new TriageCapacityTracker(options.triageCapacityPolicy);

  app.post<{
    Params: { trackerKind: string };
  }>('/api/v1/webhooks/tracker/:trackerKind', async (request, reply) => {
    const trackerKind = request.params.trackerKind;
    if (trackerKind !== 'jira' && trackerKind !== 'linear') {
      return sendTrackerError(
        reply,
        404,
        'tracker_kind_not_supported',
        'Tracker webhook kind must be jira or linear.',
      );
    }

    const secret = options.trackerWebhookSecrets?.[trackerKind];
    const rawBody = rawBodyOf(request.body);
    const signatureValid =
      secret !== undefined &&
      secret.trim() !== '' &&
      createTrackerVerifier(trackerKind, secret).verifyWebhook({
        rawBody,
        headers: request.headers,
      });
    if (!signatureValid) {
      return sendTrackerError(
        reply,
        401,
        'tracker_webhook_signature_invalid',
        secret === undefined || secret.trim() === ''
          ? 'Tracker webhook secret is not configured.'
          : 'Tracker webhook HMAC-SHA256 signature is invalid.',
      );
    }

    const payload = trackerWebhookPayload(request.body);
    const orgId = resolveWebhookOrgId(
      payload,
      request,
      options.authMode,
      options.defaultOrgId,
    );
    if (!orgId) {
      return sendTrackerError(
        reply,
        400,
        'tracker_webhook_org_required',
        'A signed tracker webhook orgId is required.',
      );
    }

    const now = Date.now();
    const capacityResult = capacityTracker.evaluate(orgId, now);
    if (!capacityResult.allowed) {
      const retry = retryAfterSeconds(capacityResult, now);
      await options.appendAudit({
        orgId,
        eventKey: `tracker-webhook-capacity:${crypto.randomUUID()}`,
        eventType: 'tracker_webhook_capacity_rejected',
        actorSubject: `tracker-webhook:${trackerKind}`,
        payload: {
          trackerKind,
          reason: capacityResult.reason,
          retryAfterSeconds: retry,
        },
      });
      return reply
        .code(429)
        .header('retry-after', String(retry))
        .send({
          error: 'triage_capacity_exhausted',
          reason: capacityResult.reason,
          retryAfterSeconds: retry,
        });
    }
    capacityTracker.recordRequest(orgId, now);

    const projectId = resolveWebhookProjectId(payload, request, options.authMode);
    if (!projectId) {
      return sendTrackerError(
        reply,
        400,
        'tracker_webhook_project_required',
        'A signed tracker webhook projectId is required.',
      );
    }
    const project = await options.specStore.getProject(orgId, projectId);
    if (!project) {
      return sendTrackerError(
        reply,
        404,
        'project_not_found',
        'Tracker webhook project was not found.',
      );
    }

    const issue = normalizeTrackerIssue(trackerKind, payload);
    const existing = await options.issueIntakeRepository.findByExternalIssue(
      orgId,
      projectId,
      trackerKind,
      issue.externalIssueId,
    );
    if (existing?.phase === 'closed') {
      return sendTrackerError(
        reply,
        409,
        'issue_intake_closed',
        'Closed issue intakes cannot be reopened by tracker webhooks.',
      );
    }

    const declaredMetadata = asRecord(payload.metadata) ?? {};
    const metadata = {
      ...(existing?.metadata ?? {}),
      ...declaredMetadata,
      tracker: {
        ...((existing?.metadata.tracker as Record<string, unknown> | undefined) ?? {}),
        kind: trackerKind,
        externalIssueId: issue.externalIssueId,
        ...(issue.status ? { status: issue.status } : {}),
      },
    };
    const intake = await options.issueIntakeRepository.upsertIntake({
      orgId,
      id: crypto.randomUUID(),
      projectId,
      sourceKind: trackerKind,
      externalIssueId: issue.externalIssueId,
      issueNumber: issue.issueNumber,
      issueUrl: issue.issueUrl,
      title: issue.title,
      reservedChangeKey:
        existing?.reservedChangeKey ??
        reserveIssueChangeKey(issue.issueNumber, issue.title),
      profile:
        existing?.profile ?? selectIssueProfile({ labels: issue.labels }),
      phase: existing?.phase ?? 'triage_queued',
      triageCommentId: existing?.triageCommentId ?? null,
      latestIssueSnapshotSha: existing?.latestIssueSnapshotSha ?? null,
      clarificationsLeft: existing?.clarificationsLeft ?? 2,
      autoImplRequested: existing?.autoImplRequested ?? false,
      metadata,
    });

    await options.appendAudit({
      orgId,
      eventKey: `tracker-webhook-ingested:${orgId}:${projectId}:${trackerKind}:${issue.externalIssueId}`,
      eventType: 'tracker_webhook_ingested',
      actorSubject: `tracker-webhook:${trackerKind}`,
      payload: {
        trackerKind,
        projectId,
        intakeId: intake.id,
        externalIssueId: issue.externalIssueId,
        issueNumber: issue.issueNumber,
        reservedChangeKey: intake.reservedChangeKey,
        phase: intake.phase,
        created: !existing,
      },
    });

    return reply.code(existing ? 200 : 201).send({
      intake,
      created: !existing,
    });
  });

  app.post<{
    Params: { id: string; intakeId: string };
  }>(
    '/api/v1/projects/:id/issue-intakes/:intakeId/decompose',
    async (request, reply) => {
      const orgId = options.resolveOrgId(request);
      const actor = options.resolveActor(request);
      const project = await options.specStore.getProject(orgId, request.params.id);
      if (!project) {
        return sendTrackerError(
          reply,
          404,
          'project_not_found',
          'Project was not found.',
        );
      }
      const intake = await options.issueIntakeRepository.getIntake(
        orgId,
        request.params.intakeId,
      );
      if (!intake || intake.projectId !== project.id) {
        return sendTrackerError(
          reply,
          404,
          'issue_intake_not_found',
          'Issue intake was not found.',
        );
      }

      const childTitles = childTitlesFromBody(request.body);
      if (childTitles.length === 0) {
        return sendTrackerError(
          reply,
          400,
          'decomposition_children_required',
          'At least one child spec title is required.',
        );
      }

      let plan: EpicSpecDecompositionPlan;
      try {
        plan = planEpicSpecDecomposition({
          issueNumber: intake.issueNumber,
          title: intake.title,
          childTitles,
          maxChildSpecs: 10,
        });
      } catch (error) {
        return sendTrackerError(
          reply,
          400,
          'decomposition_plan_invalid',
          error instanceof Error ? error.message : 'Decomposition plan is invalid.',
        );
      }
      if (
        plan.children.length === 0 ||
        plan.children.some(
          (child) =>
            child.reservedChangeKey.length === 0 ||
            child.reservedChangeKey.length > 63,
        )
      ) {
        return sendTrackerError(
          reply,
          400,
          'decomposition_plan_invalid',
          'Decomposition must produce canonical child change keys of at most 63 characters.',
        );
      }

      const decomposedChangeKeys = plan.children.map(
        (child) => child.reservedChangeKey,
      );
      const updated = await options.issueIntakeRepository.updateTriageState({
        orgId,
        intakeId: intake.id,
        metadata: {
          ...intake.metadata,
          decomposedChangeKeys,
        },
      });
      if (!updated) {
        return sendTrackerError(
          reply,
          409,
          'issue_intake_update_conflict',
          'Issue intake changed concurrently.',
        );
      }
      const linkedSpecs = await linkedFrozenSpecs(
        options.specStore,
        orgId,
        project.id,
        plan,
      );
      await options.appendAudit({
        orgId,
        eventKey: `issue-intake-decomposed:${crypto.randomUUID()}`,
        eventType: 'issue_intake_decomposed',
        actorSubject: actor,
        payload: {
          projectId: project.id,
          intakeId: intake.id,
          decomposedChangeKeys,
          linkedSpecIds: linkedSpecs.map((spec) => spec.id),
        },
      });

      return reply.send({
        intake: updated,
        plan,
        linkedSpecs,
      });
    },
  );
}
