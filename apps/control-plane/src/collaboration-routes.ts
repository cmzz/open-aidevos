import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { withOrgTransaction } from '@aidevos-open/db';
import { reserveIssueChangeKey } from '@aidevos-open/issue-intake';
import type {
  IssueIntakeProfile,
  IssueIntakeRepository,
} from './issue-intake-store.js';
import type { ControlPlaneOrchestrator } from './orchestrator-store.js';
import type { TrustedEvidenceAndPublisher } from './publisher-service.js';
import { rejectSuspiciousSecrets } from './settings-routes.js';
import type { SpecStore, StoredSpecRevision } from './spec-sync-service.js';

const MAX_SPEC_FILE_BYTES = 5 * 1024 * 1024;
const MAX_COMMENT_LENGTH = 4000;
const MAX_FEEDBACK_LENGTH = 10_000;
const GIT_OID_PATTERN = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;

export interface ReviewComment {
  id: string;
  orgId: string;
  runId: string;
  generation: number;
  filePath: string;
  lineNumber: number;
  body: string;
  authorSubject: string;
  createdAt: string;
}

export interface ReviewCommentInput {
  filePath: string;
  lineNumber: number;
  body: string;
}

export interface RegisterCollaborationRoutesDeps {
  pool?: Pool;
  authMode: 'oidc' | 'local' | 'dev';
  issueIntakeRepository: IssueIntakeRepository;
  specStore: SpecStore;
  orchestrator: Pick<ControlPlaneOrchestrator, 'getRun' | 'rebaseRun'>;
  publisher: Pick<
    TrustedEvidenceAndPublisher,
    'appendAudit' | 'recordEvidenceDurable'
  >;
  resolveOrgId: (request: FastifyRequest) => string;
  resolveActor: (request: FastifyRequest) => string;
  hasApproverRole: (request: FastifyRequest) => boolean;
}

class CollaborationRequestError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
    readonly code: string,
  ) {
    super(message);
  }
}

function unwrapBody<T>(body: unknown): T {
  if (body && typeof body === 'object' && '__parsed' in body) {
    return (body as { __parsed: T }).__parsed;
  }
  return body as T;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function requiredString(
  value: unknown,
  field: string,
  maxLength: number,
): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new CollaborationRequestError(
      `${field} must be a non-empty string`,
      400,
      `invalid_${field}`,
    );
  }
  const normalized = value.trim();
  if (normalized.length > maxLength) {
    throw new CollaborationRequestError(
      `${field} must be at most ${maxLength} characters`,
      400,
      `invalid_${field}`,
    );
  }
  return normalized;
}

function optionalString(
  value: unknown,
  field: string,
  maxLength: number,
): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  return requiredString(value, field, maxLength);
}

function rejectRawSecrets(value: unknown): void {
  try {
    rejectSuspiciousSecrets(value);
  } catch (error) {
    const code =
      typeof error === 'object' && error && 'code' in error
        ? String(error.code)
        : 'raw_secret_forbidden';
    throw new CollaborationRequestError(
      error instanceof Error ? error.message : 'Raw secrets are forbidden',
      400,
      code,
    );
  }
}

function isSafeRelativePath(value: string, markdownOnly = false): boolean {
  if (
    value.length === 0 ||
    value.length > 1024 ||
    value.includes('\0') ||
    value.includes('\\') ||
    value.startsWith('/') ||
    path.posix.isAbsolute(value) ||
    path.posix.normalize(value) !== value
  ) {
    return false;
  }
  const segments = value.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    return false;
  }
  return !markdownOnly || value.toLowerCase().endsWith('.md');
}

function validateCommentInput(
  value: unknown,
  field: string,
): ReviewCommentInput {
  const record = asRecord(value);
  if (!record) {
    throw new CollaborationRequestError(
      `${field} must be an object`,
      400,
      'invalid_review_comment',
    );
  }
  const filePath = requiredString(record.filePath, `${field}.filePath`, 1024);
  if (!isSafeRelativePath(filePath)) {
    throw new CollaborationRequestError(
      `${field}.filePath must be a safe relative repository path`,
      400,
      'unsafe_file_path',
    );
  }
  if (
    !Number.isSafeInteger(record.lineNumber) ||
    Number(record.lineNumber) < 1 ||
    Number(record.lineNumber) > 2_147_483_647
  ) {
    throw new CollaborationRequestError(
      `${field}.lineNumber must be a positive integer`,
      400,
      'invalid_line_number',
    );
  }
  const body = requiredString(record.body, `${field}.body`, MAX_COMMENT_LENGTH);
  return {
    filePath,
    lineNumber: Number(record.lineNumber),
    body,
  };
}

function mapReviewComment(
  orgId: string,
  row: Record<string, unknown>,
): ReviewComment {
  return {
    id: String(row.id),
    orgId,
    runId: String(row.run_id),
    generation: Number(row.generation),
    filePath: String(row.file_path),
    lineNumber: Number(row.line_number),
    body: String(row.body),
    authorSubject: String(row.author_subject),
    createdAt: new Date(String(row.created_at)).toISOString(),
  };
}

class ReviewCommentStore {
  private readonly comments: ReviewComment[] = [];

  constructor(private readonly pool?: Pool) {}

  async list(
    orgId: string,
    runId: string,
    generation?: number,
  ): Promise<ReviewComment[]> {
    if (this.pool) {
      return withOrgTransaction(this.pool, orgId, async (client) => {
        const result = await client.query<Record<string, unknown>>(
          generation === undefined
            ? `SELECT * FROM review_comments
               WHERE org_id = $1 AND run_id = $2
               ORDER BY created_at ASC, id ASC`
            : `SELECT * FROM review_comments
               WHERE org_id = $1 AND run_id = $2 AND generation = $3
               ORDER BY created_at ASC, id ASC`,
          generation === undefined ? [orgId, runId] : [orgId, runId, generation],
        );
        return result.rows.map((row) => mapReviewComment(orgId, row));
      });
    }

    return this.comments
      .filter(
        (comment) =>
          comment.orgId === orgId &&
          comment.runId === runId &&
          (generation === undefined || comment.generation === generation),
      )
      .sort(
        (a, b) =>
          a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
      )
      .map((comment) => ({ ...comment }));
  }

  async insertMany(
    orgId: string,
    runId: string,
    generation: number,
    authorSubject: string,
    inputs: readonly ReviewCommentInput[],
  ): Promise<ReviewComment[]> {
    if (inputs.length === 0) return [];
    const createdAt = new Date().toISOString();
    const records = inputs.map((input) => ({
      id: crypto.randomUUID(),
      orgId,
      runId,
      generation,
      filePath: input.filePath,
      lineNumber: input.lineNumber,
      body: input.body,
      authorSubject,
      createdAt,
    }));

    if (this.pool) {
      return withOrgTransaction(this.pool, orgId, async (client) => {
        const saved: ReviewComment[] = [];
        for (const record of records) {
          const result = await client.query<Record<string, unknown>>(
            `INSERT INTO review_comments (
               org_id, id, run_id, generation, file_path, line_number, body,
               author_subject, created_at
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
             RETURNING *`,
            [
              record.orgId,
              record.id,
              record.runId,
              record.generation,
              record.filePath,
              record.lineNumber,
              record.body,
              record.authorSubject,
              record.createdAt,
            ],
          );
          saved.push(mapReviewComment(orgId, result.rows[0]!));
        }
        return saved;
      });
    }

    this.comments.push(...records.map((record) => ({ ...record })));
    return records.map((record) => ({ ...record }));
  }
}

function safeBundleFiles(
  bundleUri: string,
): Array<{ path: string; content: string }> | null {
  if (!bundleUri.startsWith('file://')) return null;
  const bundlePath = fileURLToPath(bundleUri);
  if (!fs.existsSync(bundlePath)) return null;
  if (fs.statSync(bundlePath).size > MAX_SPEC_FILE_BYTES) {
    throw new CollaborationRequestError(
      'Frozen spec bundle exceeds the 5 MiB safety limit',
      500,
      'spec_bundle_too_large',
    );
  }

  const parsed = JSON.parse(fs.readFileSync(bundlePath, 'utf8')) as unknown;
  const record = asRecord(parsed);
  if (!record || !Array.isArray(record.files)) {
    throw new CollaborationRequestError(
      'Frozen spec bundle has an invalid files artifact',
      500,
      'invalid_spec_bundle',
    );
  }

  const files: Array<{ path: string; content: string }> = [];
  let totalBytes = 0;
  for (const entry of record.files) {
    const fileRecord = asRecord(entry);
    const filePath = fileRecord ? optionalString(fileRecord.path, 'bundleFile.path', 1024) : undefined;
    const content = typeof fileRecord?.content === 'string' ? fileRecord.content : null;
    if (!filePath || content === null || !isSafeRelativePath(filePath, true)) {
      throw new CollaborationRequestError(
        'Frozen spec bundle contains an unsafe file path',
        500,
        'unsafe_spec_bundle_path',
      );
    }
    totalBytes += Buffer.byteLength(content);
    if (totalBytes > MAX_SPEC_FILE_BYTES) {
      throw new CollaborationRequestError(
        'Frozen spec bundle exceeds the 5 MiB safety limit',
        500,
        'spec_bundle_too_large',
      );
    }
    files.push({ path: filePath, content: content.replace(/\r\n/g, '\n') });
  }
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

function resolveSpecDirectory(
  localRepoPath: string,
  changeKey: string,
): string | null {
  if (
    changeKey.length === 0 ||
    changeKey.includes('/') ||
    changeKey.includes('\\') ||
    changeKey.includes('\0') ||
    !isSafeRelativePath(changeKey)
  ) {
    throw new CollaborationRequestError(
      'Spec change key must be a safe directory name',
      400,
      'path_traversal_forbidden',
    );
  }
  const repoRoot = fs.realpathSync(path.resolve(localRepoPath));
  const direct = path.join(repoRoot, 'openspec', 'changes', changeKey);
  if (fs.existsSync(direct)) {
    const directStat = fs.lstatSync(direct);
    if (directStat.isSymbolicLink()) {
      throw new CollaborationRequestError(
        'Symlinks are forbidden for spec directories',
        400,
        'symlink_escape_forbidden',
      );
    }
    if (directStat.isDirectory()) return fs.realpathSync(direct);
  }

  const archiveRoot = path.join(repoRoot, 'openspec', 'changes', 'archive');
  if (!fs.existsSync(archiveRoot)) return null;
  const match = fs
    .readdirSync(archiveRoot, { withFileTypes: true })
    .filter((entry) => entry.name === changeKey || entry.name.endsWith(`-${changeKey}`))
    .map((entry) => {
      if (entry.isSymbolicLink()) {
        throw new CollaborationRequestError(
          'Symlinks are forbidden for archived spec directories',
          400,
          'symlink_escape_forbidden',
        );
      }
      return entry;
    })
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(archiveRoot, entry.name))
    .sort()[0];
  return match ? fs.realpathSync(match) : null;
}

function collectLocalMarkdown(specDir: string): Array<{
  path: string;
  content: string;
}> {
  const files: Array<{ path: string; content: string }> = [];
  let totalBytes = 0;

  const visit = (directory: string): void => {
    for (const entry of fs
      .readdirSync(directory, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name))) {
      const fullPath = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) {
        throw new CollaborationRequestError(
          'Symlinks are forbidden inside spec directories',
          400,
          'symlink_escape_forbidden',
        );
      }
      if (entry.isDirectory()) {
        visit(fullPath);
        continue;
      }
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.md')) continue;

      const relativePath = path.relative(specDir, fullPath).split(path.sep).join('/');
      if (!isSafeRelativePath(relativePath, true)) {
        throw new CollaborationRequestError(
          'Spec directory contains an unsafe file path',
          400,
          'path_traversal_forbidden',
        );
      }
      const stat = fs.statSync(fullPath);
      totalBytes += stat.size;
      if (totalBytes > MAX_SPEC_FILE_BYTES) {
        throw new CollaborationRequestError(
          'Spec files exceed the 5 MiB safety limit',
          400,
          'spec_files_too_large',
        );
      }
      files.push({
        path: relativePath,
        content: fs.readFileSync(fullPath, 'utf8').replace(/\r\n/g, '\n'),
      });
    }
  };

  visit(specDir);
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

function loadSpecMarkdownFiles(
  spec: StoredSpecRevision,
  projectLocalRepoPath: string | undefined,
  requestedPath?: string,
): Array<{ path: string; content: string }> {
  if (requestedPath !== undefined && !isSafeRelativePath(requestedPath, true)) {
    throw new CollaborationRequestError(
      'path must be a safe relative Markdown file',
      400,
      'path_traversal_forbidden',
    );
  }

  let files = safeBundleFiles(spec.bundleUri);
  if (!files && projectLocalRepoPath) {
    const specDir = resolveSpecDirectory(projectLocalRepoPath, spec.changeKey);
    files = specDir ? collectLocalMarkdown(specDir) : [];
  }
  files ??= [];
  return requestedPath === undefined
    ? files
    : files.filter((file) => file.path === requestedPath);
}

function sendError(
  reply: FastifyReply,
  error: unknown,
): FastifyReply {
  if (error instanceof CollaborationRequestError) {
    return reply
      .code(error.statusCode)
      .send({ error: error.code, message: error.message });
  }
  throw error;
}

export function registerCollaborationRoutes(
  app: FastifyInstance,
  deps: RegisterCollaborationRoutesDeps,
): void {
  const comments = new ReviewCommentStore(deps.pool);

  app.post<{ Params: { id: string } }>(
    '/api/v1/projects/:id/issue-intakes',
    async (request, reply) => {
      try {
        const orgId = deps.resolveOrgId(request);
        const actor = deps.resolveActor(request);
        const body = unwrapBody<Record<string, unknown>>(request.body);
        rejectRawSecrets(body);
        const project = await deps.specStore.getProject(orgId, request.params.id);
        if (!project) {
          return reply.code(404).send({ error: 'project_not_found' });
        }

        const title = requiredString(body.title, 'title', 300);
        const description = optionalString(body.body, 'body', 20_000) ?? '';
        const profileValue = optionalString(body.profile, 'profile', 20);
        if (
          profileValue !== undefined &&
          profileValue !== 'bugfix' &&
          profileValue !== 'feature'
        ) {
          return reply
            .code(400)
            .send({ error: 'invalid_profile', message: 'profile must be bugfix or feature' });
        }
        const profile: IssueIntakeProfile = profileValue === 'feature' ? 'feature' : 'bugfix';
        const autoImplRequested = body.autoImplRequested ?? false;
        if (typeof autoImplRequested !== 'boolean') {
          return reply
            .code(400)
            .send({ error: 'invalid_auto_impl_requested' });
        }
        const sourceValue = optionalString(body.sourceKind, 'sourceKind', 20) ?? 'github';
        const sourceKind =
          sourceValue === 'jira' || sourceValue === 'linear'
            ? sourceValue
            : ['github', 'gitlab', 'gitea'].includes(sourceValue)
              ? 'forge_issue'
              : null;
        if (!sourceKind) {
          return reply.code(400).send({ error: 'invalid_source_kind' });
        }

        const existing = await deps.issueIntakeRepository.listProjectIntakes(
          orgId,
          project.id,
        );
        const localNumber =
          existing.reduce((highest, intake) => {
            const match = /^local-(\d+)$/.exec(intake.issueNumber);
            return match ? Math.max(highest, Number(match[1])) : highest;
          }, 0) + 1;
        const issueNumber = `local-${localNumber}`;
        const intake = await deps.issueIntakeRepository.upsertIntake({
          orgId,
          id: crypto.randomUUID(),
          projectId: project.id,
          sourceKind,
          externalIssueId: issueNumber,
          issueNumber,
          issueUrl: null,
          title,
          reservedChangeKey: reserveIssueChangeKey(issueNumber, title),
          profile,
          phase: 'triage_queued',
          autoImplRequested,
          metadata: {
            body: description,
            createdFromConsole: true,
            createdBy: actor,
          },
        });
        await deps.publisher.appendAudit({
          orgId,
          eventKey: `issue-intake-created:${intake.id}`,
          eventType: 'issue_intake_created',
          actorSubject: actor,
          payload: {
            projectId: project.id,
            intakeId: intake.id,
            issueNumber: intake.issueNumber,
            reservedChangeKey: intake.reservedChangeKey,
          },
        });
        return reply.code(201).send({ intake });
      } catch (error) {
        return sendError(reply, error);
      }
    },
  );

  app.post<{ Params: { id: string; intakeId: string } }>(
    '/api/v1/projects/:id/issue-intakes/:intakeId/clarify',
    async (request, reply) => {
      try {
        const orgId = deps.resolveOrgId(request);
        const actor = deps.resolveActor(request);
        const body = unwrapBody<Record<string, unknown>>(request.body);
        rejectRawSecrets(body);
        const project = await deps.specStore.getProject(orgId, request.params.id);
        const intake = await deps.issueIntakeRepository.getIntake(
          orgId,
          request.params.intakeId,
        );
        if (!project || !intake || intake.projectId !== project.id) {
          return reply.code(404).send({ error: 'issue_intake_not_found' });
        }

        const answersInput = body.answers ?? [];
        if (!Array.isArray(answersInput) || answersInput.length > 20) {
          return reply.code(400).send({ error: 'invalid_clarification_answers' });
        }
        const answers = answersInput.map((entry, index) => {
          const record = asRecord(entry);
          if (!record) {
            throw new CollaborationRequestError(
              `answers[${index}] must be an object`,
              400,
              'invalid_clarification_answer',
            );
          }
          return {
            question: optionalString(record.question, `answers[${index}].question`, 500),
            answer: requiredString(record.answer, `answers[${index}].answer`, 5000),
          };
        });
        const clarificationBody = optionalString(body.body, 'body', MAX_FEEDBACK_LENGTH);
        if (!clarificationBody && answers.length === 0) {
          return reply
            .code(400)
            .send({ error: 'clarification_content_required' });
        }
        if (intake.phase !== 'awaiting_clarification' && intake.phase !== 'spec_authoring') {
          return reply
            .code(409)
            .send({ error: 'invalid_clarification_phase', phase: intake.phase });
        }

        const clarifications = Array.isArray(intake.metadata.clarifications)
          ? [...(intake.metadata.clarifications as unknown[])]
          : [];
        clarifications.push({
          submittedBy: actor,
          submittedAt: new Date().toISOString(),
          answers,
          ...(clarificationBody ? { body: clarificationBody } : {}),
        });
        let updated = await deps.issueIntakeRepository.updateTriageState({
          orgId,
          intakeId: intake.id,
          clarificationsLeft: Math.max(0, intake.clarificationsLeft - 1),
          metadata: { ...intake.metadata, clarifications },
        });
        if (intake.phase === 'awaiting_clarification') {
          updated =
            (await deps.issueIntakeRepository.transitionPhase({
              orgId,
              intakeId: intake.id,
              expectedPhase: 'awaiting_clarification',
              nextPhase: 'spec_authoring',
            })) ?? updated;
        }
        if (!updated) {
          return reply.code(409).send({ error: 'issue_intake_update_conflict' });
        }
        await deps.publisher.appendAudit({
          orgId,
          eventKey: `issue-clarification-submitted:${crypto.randomUUID()}`,
          eventType: 'issue_clarification_submitted',
          actorSubject: actor,
          payload: {
            projectId: project.id,
            intakeId: intake.id,
            answerCount: answers.length,
          },
        });
        return reply.send({ intake: updated });
      } catch (error) {
        return sendError(reply, error);
      }
    },
  );

  app.post<{ Params: { id: string; intakeId: string } }>(
    '/api/v1/projects/:id/issue-intakes/:intakeId/revise-spec',
    async (request, reply) => {
      try {
        const orgId = deps.resolveOrgId(request);
        const actor = deps.resolveActor(request);
        const body = unwrapBody<Record<string, unknown>>(request.body);
        rejectRawSecrets(body);
        const project = await deps.specStore.getProject(orgId, request.params.id);
        const intake = await deps.issueIntakeRepository.getIntake(
          orgId,
          request.params.intakeId,
        );
        if (!project || !intake || intake.projectId !== project.id) {
          return reply.code(404).send({ error: 'issue_intake_not_found' });
        }
        if (intake.phase === 'closed') {
          return reply.code(409).send({ error: 'issue_intake_closed' });
        }
        const feedback = requiredString(body.feedback, 'feedback', MAX_FEEDBACK_LENGTH);
        const revisionFeedback = Array.isArray(intake.metadata.revisionFeedback)
          ? [...(intake.metadata.revisionFeedback as unknown[])]
          : [];
        revisionFeedback.push({
          submittedBy: actor,
          submittedAt: new Date().toISOString(),
          feedback,
        });
        let updated = await deps.issueIntakeRepository.updateTriageState({
          orgId,
          intakeId: intake.id,
          metadata: { ...intake.metadata, revisionFeedback },
        });
        if (intake.phase === 'spec_pr_open') {
          updated =
            (await deps.issueIntakeRepository.transitionPhase({
              orgId,
              intakeId: intake.id,
              expectedPhase: 'spec_pr_open',
              nextPhase: 'superseding',
            })) ?? updated;
        }
        if (!updated) {
          return reply.code(409).send({ error: 'issue_intake_update_conflict' });
        }
        await deps.publisher.appendAudit({
          orgId,
          eventKey: `spec-revision-requested:${crypto.randomUUID()}`,
          eventType: 'spec_revision_requested',
          actorSubject: actor,
          payload: { projectId: project.id, intakeId: intake.id },
        });
        return reply.send({ intake: updated });
      } catch (error) {
        return sendError(reply, error);
      }
    },
  );

  app.get<{
    Params: { id: string; specId: string };
    Querystring: { path?: string };
  }>('/api/v1/projects/:id/specs/:specId/files', async (request, reply) => {
    try {
      const orgId = deps.resolveOrgId(request);
      const project = await deps.specStore.getProject(orgId, request.params.id);
      const revisions = project
        ? await deps.specStore.listSpecRevisions(orgId, project.id, {
            latestOnly: false,
          })
        : [];
      const spec = revisions.find((candidate) => candidate.id === request.params.specId);
      if (!project || !spec) {
        return reply.code(404).send({ error: 'spec_not_found' });
      }
      const files = loadSpecMarkdownFiles(
        spec,
        project.localRepoPath,
        request.query.path,
      );
      return reply.send({
        specId: spec.id,
        changeKey: spec.changeKey,
        revision: spec.revision,
        files,
      });
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.get<{ Params: { id: string }; Querystring: { generation?: string } }>(
    '/api/v1/runs/:id/comments',
    async (request, reply) => {
      try {
        const orgId = deps.resolveOrgId(request);
        const detail = await deps.orchestrator.getRun(orgId, request.params.id);
        if (!detail) return reply.code(404).send({ error: 'run_not_found' });
        let generation: number | undefined;
        if (request.query.generation !== undefined) {
          generation = Number(request.query.generation);
          if (
            !Number.isSafeInteger(generation) ||
            generation < 1 ||
            generation > 2_147_483_647
          ) {
            return reply.code(400).send({ error: 'invalid_generation' });
          }
        }
        return reply.send({
          runId: detail.run.id,
          comments: await comments.list(orgId, detail.run.id, generation),
        });
      } catch (error) {
        return sendError(reply, error);
      }
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/runs/:id/comments',
    async (request, reply) => {
      try {
        const orgId = deps.resolveOrgId(request);
        const actor = deps.resolveActor(request);
        const body = unwrapBody<Record<string, unknown>>(request.body);
        rejectRawSecrets(body);
        const detail = await deps.orchestrator.getRun(orgId, request.params.id);
        if (!detail) return reply.code(404).send({ error: 'run_not_found' });
        const generation =
          body.generation === undefined
            ? detail.run.generation
            : Number(body.generation);
        if (
          !Number.isSafeInteger(generation) ||
          generation < 1 ||
          generation > 2_147_483_647 ||
          generation > detail.run.generation
        ) {
          return reply.code(400).send({ error: 'invalid_generation' });
        }
        const input = validateCommentInput(body, 'comment');
        const [comment] = await comments.insertMany(
          orgId,
          detail.run.id,
          generation,
          actor,
          [input],
        );
        return reply.code(201).send({ comment });
      } catch (error) {
        return sendError(reply, error);
      }
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/runs/:id/request-changes',
    async (request, reply) => {
      try {
        const orgId = deps.resolveOrgId(request);
        const actor = deps.resolveActor(request);
        if (deps.authMode !== 'dev' && !deps.hasApproverRole(request)) {
          return reply
            .code(403)
            .send({ error: 'approver_role_required', message: 'Approver RBAC role required.' });
        }
        const body = unwrapBody<Record<string, unknown>>(request.body);
        rejectRawSecrets(body);
        const expectedGeneration = Number(body.expectedGeneration);
        const expectedHeadSha = requiredString(
          body.expectedHeadSha,
          'expectedHeadSha',
          64,
        );
        const expectedDiffSha = optionalString(
          body.expectedDiffSha,
          'expectedDiffSha',
          64,
        );
        if (
          !Number.isSafeInteger(expectedGeneration) ||
          expectedGeneration < 1 ||
          expectedGeneration > 2_147_483_647 ||
          !GIT_OID_PATTERN.test(expectedHeadSha) ||
          (expectedDiffSha !== undefined && !SHA256_PATTERN.test(expectedDiffSha))
        ) {
          return reply.code(400).send({ error: 'invalid_generation_or_sha' });
        }
        const summary = requiredString(body.summary, 'summary', 8000);
        const commentsInput = body.comments ?? [];
        if (!Array.isArray(commentsInput) || commentsInput.length > 100) {
          return reply.code(400).send({ error: 'invalid_review_comments' });
        }
        const reviewComments = commentsInput.map((entry, index) =>
          validateCommentInput(entry, `comments[${index}]`),
        );

        const detail = await deps.orchestrator.getRun(orgId, request.params.id);
        if (!detail) return reply.code(404).send({ error: 'run_not_found' });
        if (detail.run.generation !== expectedGeneration) {
          return reply
            .code(412)
            .send({ error: 'generation_mismatch', generation: detail.run.generation });
        }
        if (!detail.run.headSha || detail.run.headSha !== expectedHeadSha) {
          return reply.code(412).send({ error: 'head_sha_mismatch' });
        }
        if (
          !detail.run.diffSha ||
          (expectedDiffSha !== undefined && expectedDiffSha !== detail.run.diffSha)
        ) {
          return reply.code(412).send({ error: 'diff_sha_mismatch' });
        }
        const evidenceTask = detail.tasks.find((task) => task.kind === 'human_gate')
          ?? detail.tasks[0];
        if (!evidenceTask) {
          return reply.code(412).send({ error: 'missing_evidence_task' });
        }

        const commentsAdded = await comments.insertMany(
          orgId,
          detail.run.id,
          detail.run.generation,
          actor,
          reviewComments,
        );
        await deps.publisher.recordEvidenceDurable({
          orgId,
          runId: detail.run.id,
          taskId: evidenceTask.id,
          generation: detail.run.generation,
          leaseEpoch: 0,
          kind: 'verification',
          slot: `human-review-g${detail.run.generation}`,
          headSha: detail.run.headSha,
          diffSha: detail.run.diffSha,
          payload: {
            approved: false,
            exitCode: 1,
            summary,
            comments: reviewComments,
            requestedBy: actor,
          },
        });
        const rebased = await deps.orchestrator.rebaseRun(
          orgId,
          detail.run.id,
          detail.run.baseSha,
        );
        if (!rebased.ok) {
          return reply.code(409).send({ error: rebased.reason });
        }
        await deps.publisher.appendAudit({
          orgId,
          runId: detail.run.id,
          eventKey: `human-changes-requested:${detail.run.id}:g${detail.run.generation}`,
          eventType: 'human_changes_requested',
          actorSubject: actor,
          payload: {
            previousGeneration: detail.run.generation,
            generation: rebased.run.generation,
            headSha: expectedHeadSha,
            diffSha: detail.run.diffSha,
            commentsAdded: commentsAdded.length,
          },
        });
        return reply.send({
          ok: true,
          run: rebased.run,
          commentsAdded: commentsAdded.length,
        });
      } catch (error) {
        return sendError(reply, error);
      }
    },
  );
}
