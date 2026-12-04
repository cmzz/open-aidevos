import crypto from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import {
  AppendRequirementDefectAttachmentsInputSchema,
  CreateRequirementCommentInputSchema,
  CreateRequirementConfirmationInputSchema,
  CreateRequirementDefectInputSchema,
  CreateRequirementInputSchema,
  CreateRequirementSnapshotInputSchema,
  RequirementAttachmentSchema,
  UpdateRequirementCommentInputSchema,
  UpdateRequirementDefectInputSchema,
  UpdateRequirementInputSchema,
  type AppendRequirementDefectAttachmentsInput,
  type CreateRequirementCommentInput,
  type CreateRequirementConfirmationInput,
  type CreateRequirementDefectInput,
  type CreateRequirementInput,
  type CreateRequirementSnapshotInput,
  type Requirement,
  type RequirementAttachment,
  type RequirementComment,
  type RequirementCommentTargetKind,
  type RequirementConfirmation,
  type RequirementDefect,
  type RequirementDefectStatus,
  type RequirementPriority,
  type RequirementSnapshot,
  type RequirementSnapshotFile,
  type RequirementSource,
  type RequirementStatus,
  type UpdateRequirementCommentInput,
  type UpdateRequirementDefectInput,
  type UpdateRequirementInput,
} from '@aidevos-open/contracts';
import { withOrgTransaction } from './index.js';

export type RequirementConflictReason =
  | 'REQUEST_ID_SNAPSHOT_SHA_MISMATCH'
  | 'STALE_BASE_SNAPSHOT'
  | 'ATTACHMENT_LIMIT'
  | 'SINGLE_LEVEL_REPLY'
  | 'INVALID_TARGET'
  | 'DUPLICATE_ENTRY';

export class RequirementConflictError extends Error {
  override readonly name = 'ConflictError';
  readonly code = 'CONFLICT';
  readonly statusCode = 409;

  constructor(
    message: string,
    readonly reason: RequirementConflictReason,
  ) {
    super(message);
  }
}

export interface ListRequirementsOptions {
  includeArchived?: boolean;
  productId?: string;
  status?: RequirementStatus;
}

export interface ListRequirementCommentsOptions {
  snapshotId?: string;
  defectId?: string;
}

export interface PublishRequirementSnapshotResult {
  requirement: Requirement;
  snapshot: RequirementSnapshot;
}

export interface RequirementRepository {
  createRequirement(input: CreateRequirementInput): Promise<Requirement>;
  getRequirement(orgId: string, requirementId: string): Promise<Requirement | null>;
  listRequirements(orgId: string, options?: ListRequirementsOptions): Promise<Requirement[]>;
  updateRequirement(input: UpdateRequirementInput): Promise<Requirement | null>;
  publishSnapshot(input: CreateRequirementSnapshotInput): Promise<RequirementSnapshot>;
  createRequirementSnapshot(
    input: CreateRequirementSnapshotInput,
  ): Promise<RequirementSnapshot>;
  publishRequirementSnapshot(
    input: CreateRequirementSnapshotInput,
  ): Promise<PublishRequirementSnapshotResult>;
  getSnapshot(orgId: string, snapshotId: string): Promise<RequirementSnapshot | null>;
  listSnapshots(orgId: string, requirementId: string): Promise<RequirementSnapshot[]>;
  confirmSnapshot(
    input: CreateRequirementConfirmationInput,
  ): Promise<RequirementConfirmation>;
  listConfirmations(
    orgId: string,
    snapshotId: string,
  ): Promise<RequirementConfirmation[]>;
  createDefect(input: CreateRequirementDefectInput): Promise<RequirementDefect>;
  getDefect(orgId: string, defectId: string): Promise<RequirementDefect | null>;
  listDefects(orgId: string, requirementId: string): Promise<RequirementDefect[]>;
  updateDefect(input: UpdateRequirementDefectInput): Promise<RequirementDefect | null>;
  appendDefectAttachments(
    input: AppendRequirementDefectAttachmentsInput,
  ): Promise<RequirementDefect>;
  createComment(input: CreateRequirementCommentInput): Promise<RequirementComment>;
  getComment(orgId: string, commentId: string): Promise<RequirementComment | null>;
  listComments(
    orgId: string,
    options?: ListRequirementCommentsOptions,
  ): Promise<RequirementComment[]>;
  updateComment(input: UpdateRequirementCommentInput): Promise<RequirementComment | null>;
  deleteComment(orgId: string, commentId: string): Promise<boolean>;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function asStringArray(value: unknown): string[] {
  return asArray(value).filter((entry): entry is string => typeof entry === 'string');
}

function asRecordArray(value: unknown): Record<string, unknown>[] {
  return asArray(value).map((entry) => asRecord(entry));
}

function timestamp(value: unknown): string {
  return new Date(String(value)).toISOString();
}

function nullableString(value: unknown): string | null {
  return value === null || value === undefined ? null : String(value);
}

function mapRequirement(row: Record<string, unknown>): Requirement {
  return {
    orgId: String(row.org_id),
    productId: String(row.product_id),
    id: String(row.id),
    slug: String(row.slug),
    status: String(row.status) as RequirementStatus,
    latestVersionLabel: nullableString(row.latest_version_label),
    latestSnapshotId: nullableString(row.latest_snapshot_id),
    confirmedSnapshotId: nullableString(row.confirmed_snapshot_id),
    archived: Boolean(row.archived),
    notes: String(row.notes ?? ''),
    module: String(row.module ?? ''),
    businessTags: asStringArray(row.business_tags),
    createdAt: timestamp(row.created_at),
    updatedAt: timestamp(row.updated_at),
  };
}

function parseSnapshotFiles(value: unknown): RequirementSnapshotFile[] {
  return asRecordArray(value).map((file) => ({
    path: String(file.path ?? ''),
    objectUri: String(file.objectUri ?? file.object_uri ?? ''),
    sha256: String(file.sha256 ?? ''),
    contentType: String(file.contentType ?? file.content_type ?? ''),
    sizeBytes: Number(file.sizeBytes ?? file.size_bytes ?? 0),
  }));
}

function parseAttachments(value: unknown): RequirementAttachment[] {
  return asRecordArray(value).map((attachment) =>
    RequirementAttachmentSchema.parse({
      id: attachment.id,
      objectUri: attachment.objectUri ?? attachment.object_uri,
      sha256: attachment.sha256,
      filename: attachment.filename,
      contentType: attachment.contentType ?? attachment.content_type,
      sizeBytes: attachment.sizeBytes ?? attachment.size_bytes,
    }),
  );
}

function mapSnapshot(row: Record<string, unknown>): RequirementSnapshot {
  return {
    orgId: String(row.org_id),
    requirementId: String(row.requirement_id),
    id: String(row.id),
    requestId: String(row.request_id),
    versionLabel: String(row.version_label),
    baseSnapshotId: nullableString(row.base_snapshot_id),
    snapshotSha: String(row.snapshot_sha),
    manifestUri: String(row.manifest_uri),
    aiContextUri: String(row.ai_context_uri ?? ''),
    entryPrdPath: String(row.entry_prd_path),
    entryDemoPath: String(row.entry_demo_path ?? ''),
    filesManifest: parseSnapshotFiles(row.files_manifest),
    changeSummary: String(row.change_summary ?? ''),
    changeReason: String(row.change_reason ?? ''),
    source: String(row.source) as RequirementSource,
    warnings: asRecordArray(row.warnings),
    changedSections: asRecordArray(row.changed_sections),
    submittedByUserId: String(row.submitted_by_user_id),
    createdAt: timestamp(row.created_at),
  };
}

function mapConfirmation(row: Record<string, unknown>): RequirementConfirmation {
  return {
    orgId: String(row.org_id),
    id: String(row.id),
    snapshotId: String(row.snapshot_id),
    snapshotSha: String(row.snapshot_sha),
    actorUserId: String(row.actor_user_id),
    createdAt: timestamp(row.created_at),
  };
}

function mapDefect(row: Record<string, unknown>): RequirementDefect {
  return {
    orgId: String(row.org_id),
    requirementId: String(row.requirement_id),
    id: String(row.id),
    snapshotId: nullableString(row.snapshot_id),
    title: String(row.title),
    description: String(row.description ?? ''),
    priority: String(row.priority) as RequirementPriority,
    status: String(row.status) as RequirementDefectStatus,
    attachments: parseAttachments(row.attachments),
    linkedIssueIntakeId: nullableString(row.linked_issue_intake_id),
    createdByUserId: String(row.created_by_user_id),
    createdAt: timestamp(row.created_at),
    updatedAt: timestamp(row.updated_at),
  };
}

function mapComment(row: Record<string, unknown>): RequirementComment {
  return {
    orgId: String(row.org_id),
    id: String(row.id),
    targetKind: String(row.target_kind) as RequirementCommentTargetKind,
    snapshotId: nullableString(row.snapshot_id),
    requirementId: String(row.requirement_id),
    defectId: nullableString(row.defect_id),
    parentId: nullableString(row.parent_id),
    documentPath: String(row.document_path ?? ''),
    sectionAnchor: String(row.section_anchor ?? ''),
    sectionTitle: String(row.section_title ?? ''),
    quote: String(row.quote ?? ''),
    body: String(row.body),
    attachments: parseAttachments(row.attachments),
    resolved: Boolean(row.resolved),
    resolvedByUserId: nullableString(row.resolved_by_user_id),
    resolvedAt: row.resolved_at ? timestamp(row.resolved_at) : null,
    authorUserId: String(row.author_user_id),
    editedAt: row.edited_at ? timestamp(row.edited_at) : null,
    createdAt: timestamp(row.created_at),
  };
}

function serializeJsonb(value: unknown): string {
  return JSON.stringify(value) ?? 'null';
}

function cloneRequirement(requirement: Requirement): Requirement {
  return {
    ...requirement,
    businessTags: [...requirement.businessTags],
  };
}

function cloneSnapshot(snapshot: RequirementSnapshot): RequirementSnapshot {
  return {
    ...snapshot,
    filesManifest: snapshot.filesManifest.map((file) => ({ ...file })),
    warnings: snapshot.warnings.map((warning) => ({ ...warning })),
    changedSections: snapshot.changedSections.map((section) => ({ ...section })),
  };
}

function cloneDefect(defect: RequirementDefect): RequirementDefect {
  return {
    ...defect,
    attachments: defect.attachments.map((attachment) => ({ ...attachment })),
  };
}

function cloneComment(comment: RequirementComment): RequirementComment {
  return {
    ...comment,
    attachments: comment.attachments.map((attachment) => ({ ...attachment })),
  };
}

function assertSnapshotBase(
  expectedBaseSnapshotId: string | null,
  currentSnapshotId: string | null,
): void {
  if (expectedBaseSnapshotId !== currentSnapshotId) {
    throw new RequirementConflictError(
      `Stale baseSnapshotId; expected ${currentSnapshotId ?? 'null'}`,
      'STALE_BASE_SNAPSHOT',
    );
  }
}

function validateAttachmentLimit(
  current: readonly RequirementAttachment[],
  additions: readonly RequirementAttachment[],
  replace: boolean,
): RequirementAttachment[] {
  const next = replace ? [...additions] : [...current, ...additions];
  if (next.length > 8) {
    throw new RequirementConflictError(
      'A requirement defect can contain at most 8 attachments',
      'ATTACHMENT_LIMIT',
    );
  }
  const ids = new Set<string>();
  for (const attachment of next) {
    if (ids.has(attachment.id)) {
      throw new RequirementConflictError(
        `Duplicate defect attachment id: ${attachment.id}`,
        'DUPLICATE_ENTRY',
      );
    }
    ids.add(attachment.id);
  }
  return next;
}

function requireRow(row: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!row) throw new Error('Required requirement record was not found');
  return row;
}

function isUniqueViolation(error: unknown): boolean {
  return asRecord(error).code === '23505';
}

async function publishSnapshotWithClient(
  client: PoolClient,
  input: CreateRequirementSnapshotInput,
): Promise<PublishRequirementSnapshotResult> {
  const requirementResult = await client.query<Record<string, unknown>>(
    `SELECT * FROM requirements
     WHERE org_id = $1 AND id = $2
     FOR UPDATE`,
    [input.orgId, input.requirementId],
  );
  const requirement = mapRequirement(requireRow(requirementResult.rows[0]));

  const existingResult = await client.query<Record<string, unknown>>(
    `SELECT * FROM requirement_snapshots
     WHERE org_id = $1 AND requirement_id = $2 AND request_id = $3`,
    [input.orgId, input.requirementId, input.requestId],
  );
  const existing = existingResult.rows[0];
  if (existing) {
    const snapshot = mapSnapshot(existing);
    if (snapshot.snapshotSha !== input.snapshotSha) {
      throw new RequirementConflictError(
        'requestId already exists with a different snapshotSha',
        'REQUEST_ID_SNAPSHOT_SHA_MISMATCH',
      );
    }
    return { requirement, snapshot };
  }

  assertSnapshotBase(input.baseSnapshotId, requirement.latestSnapshotId);

  const snapshotResult = await client.query<Record<string, unknown>>(
    `INSERT INTO requirement_snapshots (
       org_id,
       requirement_id,
       id,
       request_id,
       version_label,
       base_snapshot_id,
       snapshot_sha,
       manifest_uri,
       ai_context_uri,
       entry_prd_path,
       entry_demo_path,
       files_manifest,
       change_summary,
       change_reason,
       source,
       warnings,
       changed_sections,
       submitted_by_user_id
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
     RETURNING *`,
    [
      input.orgId,
      input.requirementId,
      input.id ?? crypto.randomUUID(),
      input.requestId,
      input.versionLabel,
      input.baseSnapshotId,
      input.snapshotSha,
      input.manifestUri,
      input.aiContextUri ?? '',
      input.entryPrdPath,
      input.entryDemoPath ?? '',
      serializeJsonb(input.filesManifest ?? []),
      input.changeSummary ?? '',
      input.changeReason ?? '',
      input.source ?? 'api',
      serializeJsonb(input.warnings ?? []),
      serializeJsonb(input.changedSections ?? []),
      input.submittedByUserId,
    ],
  );
  const snapshot = mapSnapshot(requireRow(snapshotResult.rows[0]));

  const updatedRequirementResult = await client.query<Record<string, unknown>>(
    `UPDATE requirements
     SET latest_version_label = $3,
         latest_snapshot_id = $4,
         confirmed_snapshot_id = NULL,
         updated_at = now()
     WHERE org_id = $1 AND id = $2
     RETURNING *`,
    [input.orgId, input.requirementId, input.versionLabel, snapshot.id],
  );
  return {
    requirement: mapRequirement(requireRow(updatedRequirementResult.rows[0])),
    snapshot,
  };
}

export class PgRequirementRepository implements RequirementRepository {
  constructor(private readonly pool: Pool) {}

  async createRequirement(input: CreateRequirementInput): Promise<Requirement> {
    const parsed = CreateRequirementInputSchema.parse(input);
    try {
      return await withOrgTransaction(this.pool, parsed.orgId, async (client) => {
        const result = await client.query<Record<string, unknown>>(
          `INSERT INTO requirements (
             org_id,
             product_id,
             id,
             slug,
             status,
             notes,
             module,
             business_tags
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           RETURNING *`,
          [
            parsed.orgId,
            parsed.productId,
            parsed.id ?? crypto.randomUUID(),
            parsed.slug,
            parsed.status ?? 'draft',
            parsed.notes ?? '',
            parsed.module ?? '',
            serializeJsonb(parsed.businessTags ?? []),
          ],
        );
        return mapRequirement(requireRow(result.rows[0]));
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new RequirementConflictError(
          `Requirement slug already exists: ${parsed.slug}`,
          'DUPLICATE_ENTRY',
        );
      }
      throw error;
    }
  }

  async getRequirement(orgId: string, requirementId: string): Promise<Requirement | null> {
    return withOrgTransaction(this.pool, orgId, async (client) => {
      const result = await client.query<Record<string, unknown>>(
        `SELECT * FROM requirements WHERE org_id = $1 AND id = $2`,
        [orgId, requirementId],
      );
      return result.rows[0] ? mapRequirement(result.rows[0]) : null;
    });
  }

  async listRequirements(
    orgId: string,
    options: ListRequirementsOptions = {},
  ): Promise<Requirement[]> {
    return withOrgTransaction(this.pool, orgId, async (client) => {
      const conditions = ['org_id = $1'];
      const params: unknown[] = [orgId];
      if (!options.includeArchived) conditions.push('archived = false');
      if (options.productId) {
        params.push(options.productId);
        conditions.push(`product_id = $${params.length}`);
      }
      if (options.status) {
        params.push(options.status);
        conditions.push(`status = $${params.length}`);
      }
      const result = await client.query<Record<string, unknown>>(
        `SELECT * FROM requirements
         WHERE ${conditions.join(' AND ')}
         ORDER BY created_at, id`,
        params,
      );
      return result.rows.map(mapRequirement);
    });
  }

  async updateRequirement(input: UpdateRequirementInput): Promise<Requirement | null> {
    const parsed = UpdateRequirementInputSchema.parse(input);
    return withOrgTransaction(this.pool, parsed.orgId, async (client) => {
      const currentResult = await client.query<Record<string, unknown>>(
        `SELECT * FROM requirements WHERE org_id = $1 AND id = $2 FOR UPDATE`,
        [parsed.orgId, parsed.requirementId],
      );
      const currentRow = currentResult.rows[0];
      if (!currentRow) return null;
      const current = mapRequirement(currentRow);
      if (parsed.baseSnapshotId !== undefined) {
        assertSnapshotBase(parsed.baseSnapshotId, current.latestSnapshotId);
      }

      const assignments = ['updated_at = now()'];
      const params: unknown[] = [parsed.orgId, parsed.requirementId];
      const addAssignment = (column: string, value: unknown): void => {
        params.push(value);
        assignments.push(`${column} = $${params.length}`);
      };
      if (parsed.slug !== undefined) addAssignment('slug', parsed.slug);
      if (parsed.status !== undefined) addAssignment('status', parsed.status);
      if (parsed.notes !== undefined) addAssignment('notes', parsed.notes);
      if (parsed.module !== undefined) addAssignment('module', parsed.module);
      if (parsed.businessTags !== undefined) {
        addAssignment('business_tags', serializeJsonb(parsed.businessTags));
      }
      if (parsed.archived !== undefined) addAssignment('archived', parsed.archived);

      const result = await client.query<Record<string, unknown>>(
        `UPDATE requirements
         SET ${assignments.join(', ')}
         WHERE org_id = $1 AND id = $2
         RETURNING *`,
        params,
      );
      return mapRequirement(requireRow(result.rows[0]));
    });
  }

  async publishSnapshot(
    input: CreateRequirementSnapshotInput,
  ): Promise<RequirementSnapshot> {
    const parsed = CreateRequirementSnapshotInputSchema.parse(input);
    return withOrgTransaction(this.pool, parsed.orgId, async (client) => {
      const result = await publishSnapshotWithClient(client, parsed);
      return result.snapshot;
    });
  }

  async createRequirementSnapshot(
    input: CreateRequirementSnapshotInput,
  ): Promise<RequirementSnapshot> {
    return this.publishSnapshot(input);
  }

  async publishRequirementSnapshot(
    input: CreateRequirementSnapshotInput,
  ): Promise<PublishRequirementSnapshotResult> {
    const parsed = CreateRequirementSnapshotInputSchema.parse(input);
    return withOrgTransaction(this.pool, parsed.orgId, async (client) =>
      publishSnapshotWithClient(client, parsed),
    );
  }

  async getSnapshot(orgId: string, snapshotId: string): Promise<RequirementSnapshot | null> {
    return withOrgTransaction(this.pool, orgId, async (client) => {
      const result = await client.query<Record<string, unknown>>(
        `SELECT * FROM requirement_snapshots WHERE org_id = $1 AND id = $2`,
        [orgId, snapshotId],
      );
      return result.rows[0] ? mapSnapshot(result.rows[0]) : null;
    });
  }

  async listSnapshots(
    orgId: string,
    requirementId: string,
  ): Promise<RequirementSnapshot[]> {
    return withOrgTransaction(this.pool, orgId, async (client) => {
      const result = await client.query<Record<string, unknown>>(
        `SELECT * FROM requirement_snapshots
         WHERE org_id = $1 AND requirement_id = $2
         ORDER BY created_at, id`,
        [orgId, requirementId],
      );
      return result.rows.map(mapSnapshot);
    });
  }

  async confirmSnapshot(
    input: CreateRequirementConfirmationInput,
  ): Promise<RequirementConfirmation> {
    const parsed = CreateRequirementConfirmationInputSchema.parse(input);
    return withOrgTransaction(this.pool, parsed.orgId, async (client) => {
      const requirementResult = await client.query<Record<string, unknown>>(
        `SELECT requirements.*
         FROM requirements
         JOIN requirement_snapshots
           ON requirement_snapshots.org_id = requirements.org_id
          AND requirement_snapshots.requirement_id = requirements.id
         WHERE requirements.org_id = $1
           AND requirement_snapshots.id = $2
         FOR UPDATE OF requirements`,
        [parsed.orgId, parsed.snapshotId],
      );
      const requirement = mapRequirement(requireRow(requirementResult.rows[0]));
      const snapshotResult = await client.query<Record<string, unknown>>(
        `SELECT * FROM requirement_snapshots
         WHERE org_id = $1 AND id = $2
         FOR UPDATE`,
        [parsed.orgId, parsed.snapshotId],
      );
      const snapshot = mapSnapshot(requireRow(snapshotResult.rows[0]));
      if (snapshot.snapshotSha !== parsed.snapshotSha) {
        throw new RequirementConflictError(
          'Confirmation snapshotSha does not match the immutable snapshot',
          'REQUEST_ID_SNAPSHOT_SHA_MISMATCH',
        );
      }

      const existingResult = await client.query<Record<string, unknown>>(
        `SELECT * FROM requirement_confirmations
         WHERE org_id = $1 AND snapshot_id = $2 AND actor_user_id = $3`,
        [parsed.orgId, parsed.snapshotId, parsed.actorUserId],
      );
      if (existingResult.rows[0]) {
        return mapConfirmation(existingResult.rows[0]);
      }

      const confirmationResult = await client.query<Record<string, unknown>>(
        `INSERT INTO requirement_confirmations (
           org_id,
           id,
           snapshot_id,
           snapshot_sha,
           actor_user_id
         )
         VALUES ($1, $2, $3, $4, $5)
         RETURNING *`,
        [
          parsed.orgId,
          parsed.id ?? crypto.randomUUID(),
          parsed.snapshotId,
          parsed.snapshotSha,
          parsed.actorUserId,
        ],
      );
      const confirmation = mapConfirmation(requireRow(confirmationResult.rows[0]));

      if (requirement.latestSnapshotId === snapshot.id) {
        await client.query<Record<string, unknown>>(
          `UPDATE requirements
           SET confirmed_snapshot_id = $3,
               updated_at = now()
           WHERE org_id = $1 AND id = $2 AND latest_snapshot_id = $3`,
          [parsed.orgId, requirement.id, snapshot.id],
        );
      }
      return confirmation;
    });
  }

  async listConfirmations(
    orgId: string,
    snapshotId: string,
  ): Promise<RequirementConfirmation[]> {
    return withOrgTransaction(this.pool, orgId, async (client) => {
      const result = await client.query<Record<string, unknown>>(
        `SELECT * FROM requirement_confirmations
         WHERE org_id = $1 AND snapshot_id = $2
         ORDER BY created_at, id`,
        [orgId, snapshotId],
      );
      return result.rows.map(mapConfirmation);
    });
  }

  async createDefect(input: CreateRequirementDefectInput): Promise<RequirementDefect> {
    const parsed = CreateRequirementDefectInputSchema.parse(input);
    const attachments = validateAttachmentLimit([], parsed.attachments ?? [], true);
    return withOrgTransaction(this.pool, parsed.orgId, async (client) => {
      const requirementResult = await client.query<Record<string, unknown>>(
        `SELECT id FROM requirements WHERE org_id = $1 AND id = $2 FOR UPDATE`,
        [parsed.orgId, parsed.requirementId],
      );
      if (!requirementResult.rows[0]) {
        throw new Error(`Requirement not found: ${parsed.requirementId}`);
      }
      if (parsed.snapshotId) {
        const snapshotResult = await client.query<Record<string, unknown>>(
          `SELECT id FROM requirement_snapshots
           WHERE org_id = $1 AND requirement_id = $2 AND id = $3`,
          [parsed.orgId, parsed.requirementId, parsed.snapshotId],
        );
        if (!snapshotResult.rows[0]) {
          throw new RequirementConflictError(
            'Defect snapshot does not belong to the requirement',
            'INVALID_TARGET',
          );
        }
      }
      const result = await client.query<Record<string, unknown>>(
        `INSERT INTO requirement_defects (
           org_id,
           requirement_id,
           id,
           snapshot_id,
           title,
           description,
           priority,
           status,
           attachments,
           linked_issue_intake_id,
           created_by_user_id
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         RETURNING *`,
        [
          parsed.orgId,
          parsed.requirementId,
          parsed.id ?? crypto.randomUUID(),
          parsed.snapshotId ?? null,
          parsed.title,
          parsed.description ?? '',
          parsed.priority ?? 'P2',
          parsed.status ?? 'open',
          serializeJsonb(attachments),
          parsed.linkedIssueIntakeId ?? null,
          parsed.createdByUserId,
        ],
      );
      return mapDefect(requireRow(result.rows[0]));
    });
  }

  async getDefect(orgId: string, defectId: string): Promise<RequirementDefect | null> {
    return withOrgTransaction(this.pool, orgId, async (client) => {
      const result = await client.query<Record<string, unknown>>(
        `SELECT * FROM requirement_defects WHERE org_id = $1 AND id = $2`,
        [orgId, defectId],
      );
      return result.rows[0] ? mapDefect(result.rows[0]) : null;
    });
  }

  async listDefects(orgId: string, requirementId: string): Promise<RequirementDefect[]> {
    return withOrgTransaction(this.pool, orgId, async (client) => {
      const result = await client.query<Record<string, unknown>>(
        `SELECT * FROM requirement_defects
         WHERE org_id = $1 AND requirement_id = $2
         ORDER BY created_at, id`,
        [orgId, requirementId],
      );
      return result.rows.map(mapDefect);
    });
  }

  async updateDefect(
    input: UpdateRequirementDefectInput,
  ): Promise<RequirementDefect | null> {
    const parsed = UpdateRequirementDefectInputSchema.parse(input);
    return withOrgTransaction(this.pool, parsed.orgId, async (client) => {
      const currentResult = await client.query<Record<string, unknown>>(
        `SELECT * FROM requirement_defects
         WHERE org_id = $1 AND id = $2
         FOR UPDATE`,
        [parsed.orgId, parsed.defectId],
      );
      const currentRow = currentResult.rows[0];
      if (!currentRow) return null;
      const current = mapDefect(currentRow);
      const attachments =
        parsed.attachments === undefined
          ? current.attachments
          : validateAttachmentLimit([], parsed.attachments, true);

      const assignments = ['updated_at = now()'];
      const params: unknown[] = [parsed.orgId, parsed.defectId];
      const addAssignment = (column: string, value: unknown): void => {
        params.push(value);
        assignments.push(`${column} = $${params.length}`);
      };
      if (parsed.title !== undefined) addAssignment('title', parsed.title);
      if (parsed.description !== undefined) {
        addAssignment('description', parsed.description);
      }
      if (parsed.priority !== undefined) addAssignment('priority', parsed.priority);
      if (parsed.status !== undefined) addAssignment('status', parsed.status);
      if (parsed.attachments !== undefined) {
        addAssignment('attachments', serializeJsonb(attachments));
      }
      if (parsed.linkedIssueIntakeId !== undefined) {
        addAssignment('linked_issue_intake_id', parsed.linkedIssueIntakeId);
      }

      const result = await client.query<Record<string, unknown>>(
        `UPDATE requirement_defects
         SET ${assignments.join(', ')}
         WHERE org_id = $1 AND id = $2
         RETURNING *`,
        params,
      );
      return mapDefect(requireRow(result.rows[0]));
    });
  }

  async appendDefectAttachments(
    input: AppendRequirementDefectAttachmentsInput,
  ): Promise<RequirementDefect> {
    const parsed = AppendRequirementDefectAttachmentsInputSchema.parse(input);
    return withOrgTransaction(this.pool, parsed.orgId, async (client) => {
      const currentResult = await client.query<Record<string, unknown>>(
        `SELECT * FROM requirement_defects
         WHERE org_id = $1 AND id = $2
         FOR UPDATE`,
        [parsed.orgId, parsed.defectId],
      );
      const current = mapDefect(requireRow(currentResult.rows[0]));
      const attachments = validateAttachmentLimit(
        current.attachments,
        parsed.attachments,
        false,
      );
      const result = await client.query<Record<string, unknown>>(
        `UPDATE requirement_defects
         SET attachments = $3,
             updated_at = now()
         WHERE org_id = $1 AND id = $2
         RETURNING *`,
        [parsed.orgId, parsed.defectId, serializeJsonb(attachments)],
      );
      return mapDefect(requireRow(result.rows[0]));
    });
  }

  async createComment(input: CreateRequirementCommentInput): Promise<RequirementComment> {
    const parsed = CreateRequirementCommentInputSchema.parse(input);
    return withOrgTransaction(this.pool, parsed.orgId, async (client) => {
      const requirementResult = await client.query<Record<string, unknown>>(
        `SELECT id FROM requirements WHERE org_id = $1 AND id = $2 FOR UPDATE`,
        [parsed.orgId, parsed.requirementId],
      );
      if (!requirementResult.rows[0]) {
        throw new Error(`Requirement not found: ${parsed.requirementId}`);
      }
      const snapshotId = parsed.snapshotId ?? null;
      const defectId = parsed.defectId ?? null;
      if (snapshotId) {
        const snapshotResult = await client.query<Record<string, unknown>>(
          `SELECT id FROM requirement_snapshots
           WHERE org_id = $1 AND requirement_id = $2 AND id = $3`,
          [parsed.orgId, parsed.requirementId, snapshotId],
        );
        if (!snapshotResult.rows[0]) {
          throw new RequirementConflictError(
            'Comment snapshot does not belong to the requirement',
            'INVALID_TARGET',
          );
        }
      }
      if (defectId) {
        const defectResult = await client.query<Record<string, unknown>>(
          `SELECT id FROM requirement_defects
           WHERE org_id = $1 AND requirement_id = $2 AND id = $3`,
          [parsed.orgId, parsed.requirementId, defectId],
        );
        if (!defectResult.rows[0]) {
          throw new RequirementConflictError(
            'Comment defect does not belong to the requirement',
            'INVALID_TARGET',
          );
        }
      }

      const parentId = parsed.parentId ?? null;
      if (parentId) {
        const parentResult = await client.query<Record<string, unknown>>(
          `SELECT * FROM requirement_comments
           WHERE org_id = $1 AND id = $2
           FOR UPDATE`,
          [parsed.orgId, parentId],
        );
        const parent = mapComment(requireRow(parentResult.rows[0]));
        if (
          parent.parentId !== null ||
          parent.targetKind !== 'snapshot_section' ||
          parent.requirementId !== parsed.requirementId ||
          parent.snapshotId !== snapshotId
        ) {
          throw new RequirementConflictError(
            'Replies must target the same section and cannot nest',
            'SINGLE_LEVEL_REPLY',
          );
        }
      }

      const result = await client.query<Record<string, unknown>>(
        `INSERT INTO requirement_comments (
           org_id,
           id,
           target_kind,
           snapshot_id,
           requirement_id,
           defect_id,
           parent_id,
           document_path,
           section_anchor,
           section_title,
           quote,
           body,
           attachments,
           author_user_id
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
         RETURNING *`,
        [
          parsed.orgId,
          parsed.id ?? crypto.randomUUID(),
          parsed.targetKind,
          snapshotId,
          parsed.requirementId,
          defectId,
          parentId,
          parsed.documentPath ?? '',
          parsed.sectionAnchor ?? '',
          parsed.sectionTitle ?? '',
          parentId ? '' : parsed.quote ?? '',
          parsed.body,
          serializeJsonb(parsed.attachments ?? []),
          parsed.authorUserId,
        ],
      );
      return mapComment(requireRow(result.rows[0]));
    });
  }

  async getComment(orgId: string, commentId: string): Promise<RequirementComment | null> {
    return withOrgTransaction(this.pool, orgId, async (client) => {
      const result = await client.query<Record<string, unknown>>(
        `SELECT * FROM requirement_comments WHERE org_id = $1 AND id = $2`,
        [orgId, commentId],
      );
      return result.rows[0] ? mapComment(result.rows[0]) : null;
    });
  }

  async listComments(
    orgId: string,
    options: ListRequirementCommentsOptions = {},
  ): Promise<RequirementComment[]> {
    return withOrgTransaction(this.pool, orgId, async (client) => {
      const conditions = ['org_id = $1'];
      const params: unknown[] = [orgId];
      if (options.snapshotId) {
        params.push(options.snapshotId);
        conditions.push(`snapshot_id = $${params.length}`);
      }
      if (options.defectId) {
        params.push(options.defectId);
        conditions.push(`defect_id = $${params.length}`);
      }
      const result = await client.query<Record<string, unknown>>(
        `SELECT * FROM requirement_comments
         WHERE ${conditions.join(' AND ')}
         ORDER BY created_at, id`,
        params,
      );
      return result.rows.map(mapComment);
    });
  }

  async updateComment(
    input: UpdateRequirementCommentInput,
  ): Promise<RequirementComment | null> {
    const parsed = UpdateRequirementCommentInputSchema.parse(input);
    return withOrgTransaction(this.pool, parsed.orgId, async (client) => {
      const currentResult = await client.query<Record<string, unknown>>(
        `SELECT * FROM requirement_comments
         WHERE org_id = $1 AND id = $2
         FOR UPDATE`,
        [parsed.orgId, parsed.commentId],
      );
      const currentRow = currentResult.rows[0];
      if (!currentRow) return null;
      const current = mapComment(currentRow);
      const quote = parsed.quote ?? current.quote;
      const resolved = parsed.resolved ?? current.resolved;
      if (current.parentId !== null && (quote !== '' || resolved)) {
        throw new RequirementConflictError(
          'Replies cannot carry a quote or resolved state',
          'SINGLE_LEVEL_REPLY',
        );
      }
      const resolvedByUserId =
        resolved === false ? null : parsed.resolvedByUserId ?? current.resolvedByUserId;
      const resolvedAt =
        resolved === false
          ? null
          : parsed.resolvedAt ?? current.resolvedAt ?? new Date().toISOString();
      if (resolved && !resolvedByUserId) {
        throw new Error('resolvedByUserId is required to resolve a comment');
      }

      const assignments = ['edited_at = $3'];
      const params: unknown[] = [
        parsed.orgId,
        parsed.commentId,
        parsed.editedAt ?? new Date().toISOString(),
      ];
      const addAssignment = (column: string, value: unknown): void => {
        params.push(value);
        assignments.push(`${column} = $${params.length}`);
      };
      if (parsed.body !== undefined) addAssignment('body', parsed.body);
      if (parsed.quote !== undefined) addAssignment('quote', quote);
      if (parsed.attachments !== undefined) {
        addAssignment('attachments', serializeJsonb(parsed.attachments));
      }
      addAssignment('resolved', resolved);
      addAssignment('resolved_by_user_id', resolvedByUserId);
      addAssignment('resolved_at', resolvedAt);

      const result = await client.query<Record<string, unknown>>(
        `UPDATE requirement_comments
         SET ${assignments.join(', ')}
         WHERE org_id = $1 AND id = $2
         RETURNING *`,
        params,
      );
      return mapComment(requireRow(result.rows[0]));
    });
  }

  async deleteComment(orgId: string, commentId: string): Promise<boolean> {
    return withOrgTransaction(this.pool, orgId, async (client) => {
      const result = await client.query(
        `DELETE FROM requirement_comments
         WHERE org_id = $1 AND id = $2`,
        [orgId, commentId],
      );
      return (result.rowCount ?? 0) > 0;
    });
  }
}

export class InMemoryRequirementRepository implements RequirementRepository {
  private readonly requirements = new Map<string, Requirement>();
  private readonly snapshots = new Map<string, RequirementSnapshot>();
  private readonly confirmations = new Map<string, RequirementConfirmation>();
  private readonly defects = new Map<string, RequirementDefect>();
  private readonly comments = new Map<string, RequirementComment>();

  async createRequirement(input: CreateRequirementInput): Promise<Requirement> {
    const parsed = CreateRequirementInputSchema.parse(input);
    const duplicate = [...this.requirements.values()].find(
      (requirement) => requirement.orgId === parsed.orgId && requirement.slug === parsed.slug,
    );
    if (duplicate) {
      throw new RequirementConflictError(
        `Requirement slug already exists: ${parsed.slug}`,
        'DUPLICATE_ENTRY',
      );
    }
    const now = new Date().toISOString();
    const requirement: Requirement = {
      orgId: parsed.orgId,
      productId: parsed.productId,
      id: parsed.id ?? crypto.randomUUID(),
      slug: parsed.slug,
      status: parsed.status ?? 'draft',
      latestVersionLabel: null,
      latestSnapshotId: null,
      confirmedSnapshotId: null,
      archived: false,
      notes: parsed.notes ?? '',
      module: parsed.module ?? '',
      businessTags: [...(parsed.businessTags ?? [])],
      createdAt: now,
      updatedAt: now,
    };
    this.requirements.set(`${requirement.orgId}:${requirement.id}`, requirement);
    return cloneRequirement(requirement);
  }

  async getRequirement(orgId: string, requirementId: string): Promise<Requirement | null> {
    const requirement = this.requirements.get(`${orgId}:${requirementId}`);
    return requirement ? cloneRequirement(requirement) : null;
  }

  async listRequirements(
    orgId: string,
    options: ListRequirementsOptions = {},
  ): Promise<Requirement[]> {
    return [...this.requirements.values()]
      .filter(
        (requirement) =>
          requirement.orgId === orgId &&
          (options.includeArchived || !requirement.archived) &&
          (!options.productId || requirement.productId === options.productId) &&
          (!options.status || requirement.status === options.status),
      )
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
      .map(cloneRequirement);
  }

  async updateRequirement(input: UpdateRequirementInput): Promise<Requirement | null> {
    const parsed = UpdateRequirementInputSchema.parse(input);
    const key = `${parsed.orgId}:${parsed.requirementId}`;
    const current = this.requirements.get(key);
    if (!current) return null;
    if (parsed.baseSnapshotId !== undefined) {
      assertSnapshotBase(parsed.baseSnapshotId, current.latestSnapshotId);
    }
    const updated: Requirement = {
      ...current,
      slug: parsed.slug ?? current.slug,
      status: parsed.status ?? current.status,
      notes: parsed.notes ?? current.notes,
      module: parsed.module ?? current.module,
      businessTags: [...(parsed.businessTags ?? current.businessTags)],
      archived: parsed.archived ?? current.archived,
      updatedAt: new Date().toISOString(),
    };
    this.requirements.set(key, updated);
    return cloneRequirement(updated);
  }

  async publishSnapshot(
    input: CreateRequirementSnapshotInput,
  ): Promise<RequirementSnapshot> {
    const result = await this.publishRequirementSnapshot(input);
    return result.snapshot;
  }

  async createRequirementSnapshot(
    input: CreateRequirementSnapshotInput,
  ): Promise<RequirementSnapshot> {
    return this.publishSnapshot(input);
  }

  async publishRequirementSnapshot(
    input: CreateRequirementSnapshotInput,
  ): Promise<PublishRequirementSnapshotResult> {
    const parsed = CreateRequirementSnapshotInputSchema.parse(input);
    const requirementKey = `${parsed.orgId}:${parsed.requirementId}`;
    const requirement = this.requirements.get(requirementKey);
    if (!requirement) {
      throw new Error(`Requirement not found: ${parsed.requirementId}`);
    }
    const existing = [...this.snapshots.values()].find(
      (snapshot) =>
        snapshot.orgId === parsed.orgId &&
        snapshot.requirementId === parsed.requirementId &&
        snapshot.requestId === parsed.requestId,
    );
    if (existing) {
      if (existing.snapshotSha !== parsed.snapshotSha) {
        throw new RequirementConflictError(
          'requestId already exists with a different snapshotSha',
          'REQUEST_ID_SNAPSHOT_SHA_MISMATCH',
        );
      }
      return {
        requirement: cloneRequirement(requirement),
        snapshot: cloneSnapshot(existing),
      };
    }
    assertSnapshotBase(parsed.baseSnapshotId, requirement.latestSnapshotId);

    const snapshot: RequirementSnapshot = {
      orgId: parsed.orgId,
      requirementId: parsed.requirementId,
      id: parsed.id ?? crypto.randomUUID(),
      requestId: parsed.requestId,
      versionLabel: parsed.versionLabel,
      baseSnapshotId: parsed.baseSnapshotId,
      snapshotSha: parsed.snapshotSha,
      manifestUri: parsed.manifestUri,
      aiContextUri: parsed.aiContextUri ?? '',
      entryPrdPath: parsed.entryPrdPath,
      entryDemoPath: parsed.entryDemoPath ?? '',
      filesManifest: (parsed.filesManifest ?? []).map((file) => ({ ...file })),
      changeSummary: parsed.changeSummary ?? '',
      changeReason: parsed.changeReason ?? '',
      source: parsed.source ?? 'api',
      warnings: (parsed.warnings ?? []).map((warning) => ({ ...warning })),
      changedSections: (parsed.changedSections ?? []).map((section) => ({ ...section })),
      submittedByUserId: parsed.submittedByUserId,
      createdAt: new Date().toISOString(),
    };
    this.snapshots.set(`${snapshot.orgId}:${snapshot.id}`, snapshot);
    const updatedRequirement: Requirement = {
      ...requirement,
      latestVersionLabel: snapshot.versionLabel,
      latestSnapshotId: snapshot.id,
      confirmedSnapshotId: null,
      updatedAt: new Date().toISOString(),
    };
    this.requirements.set(requirementKey, updatedRequirement);
    return {
      requirement: cloneRequirement(updatedRequirement),
      snapshot: cloneSnapshot(snapshot),
    };
  }

  async getSnapshot(orgId: string, snapshotId: string): Promise<RequirementSnapshot | null> {
    const snapshot = this.snapshots.get(`${orgId}:${snapshotId}`);
    return snapshot ? cloneSnapshot(snapshot) : null;
  }

  async listSnapshots(
    orgId: string,
    requirementId: string,
  ): Promise<RequirementSnapshot[]> {
    return [...this.snapshots.values()]
      .filter(
        (snapshot) => snapshot.orgId === orgId && snapshot.requirementId === requirementId,
      )
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
      .map(cloneSnapshot);
  }

  async confirmSnapshot(
    input: CreateRequirementConfirmationInput,
  ): Promise<RequirementConfirmation> {
    const parsed = CreateRequirementConfirmationInputSchema.parse(input);
    const snapshot = this.snapshots.get(`${parsed.orgId}:${parsed.snapshotId}`);
    if (!snapshot) throw new Error(`Requirement snapshot not found: ${parsed.snapshotId}`);
    if (snapshot.snapshotSha !== parsed.snapshotSha) {
      throw new RequirementConflictError(
        'Confirmation snapshotSha does not match the immutable snapshot',
        'REQUEST_ID_SNAPSHOT_SHA_MISMATCH',
      );
    }
    const existing = [...this.confirmations.values()].find(
      (confirmation) =>
        confirmation.orgId === parsed.orgId &&
        confirmation.snapshotId === parsed.snapshotId &&
        confirmation.actorUserId === parsed.actorUserId,
    );
    if (existing) return { ...existing };

    const confirmation: RequirementConfirmation = {
      orgId: parsed.orgId,
      id: parsed.id ?? crypto.randomUUID(),
      snapshotId: parsed.snapshotId,
      snapshotSha: parsed.snapshotSha,
      actorUserId: parsed.actorUserId,
      createdAt: new Date().toISOString(),
    };
    this.confirmations.set(`${confirmation.orgId}:${confirmation.id}`, confirmation);
    const requirement = this.requirements.get(`${snapshot.orgId}:${snapshot.requirementId}`);
    if (requirement && requirement.latestSnapshotId === snapshot.id) {
      this.requirements.set(`${requirement.orgId}:${requirement.id}`, {
        ...requirement,
        confirmedSnapshotId: snapshot.id,
        updatedAt: new Date().toISOString(),
      });
    }
    return { ...confirmation };
  }

  async listConfirmations(
    orgId: string,
    snapshotId: string,
  ): Promise<RequirementConfirmation[]> {
    return [...this.confirmations.values()]
      .filter(
        (confirmation) =>
          confirmation.orgId === orgId && confirmation.snapshotId === snapshotId,
      )
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
      .map((confirmation) => ({ ...confirmation }));
  }

  async createDefect(input: CreateRequirementDefectInput): Promise<RequirementDefect> {
    const parsed = CreateRequirementDefectInputSchema.parse(input);
    const requirement = this.requirements.get(`${parsed.orgId}:${parsed.requirementId}`);
    if (!requirement) throw new Error(`Requirement not found: ${parsed.requirementId}`);
    if (parsed.snapshotId) {
      const snapshot = this.snapshots.get(`${parsed.orgId}:${parsed.snapshotId}`);
      if (!snapshot || snapshot.requirementId !== parsed.requirementId) {
        throw new RequirementConflictError(
          'Defect snapshot does not belong to the requirement',
          'INVALID_TARGET',
        );
      }
    }
    const attachments = validateAttachmentLimit([], parsed.attachments ?? [], true);
    const now = new Date().toISOString();
    const defect: RequirementDefect = {
      orgId: parsed.orgId,
      requirementId: parsed.requirementId,
      id: parsed.id ?? crypto.randomUUID(),
      snapshotId: parsed.snapshotId ?? null,
      title: parsed.title,
      description: parsed.description ?? '',
      priority: parsed.priority ?? 'P2',
      status: parsed.status ?? 'open',
      attachments: attachments.map((attachment) => ({ ...attachment })),
      linkedIssueIntakeId: parsed.linkedIssueIntakeId ?? null,
      createdByUserId: parsed.createdByUserId,
      createdAt: now,
      updatedAt: now,
    };
    this.defects.set(`${defect.orgId}:${defect.id}`, defect);
    return cloneDefect(defect);
  }

  async getDefect(orgId: string, defectId: string): Promise<RequirementDefect | null> {
    const defect = this.defects.get(`${orgId}:${defectId}`);
    return defect ? cloneDefect(defect) : null;
  }

  async listDefects(orgId: string, requirementId: string): Promise<RequirementDefect[]> {
    return [...this.defects.values()]
      .filter((defect) => defect.orgId === orgId && defect.requirementId === requirementId)
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
      .map(cloneDefect);
  }

  async updateDefect(
    input: UpdateRequirementDefectInput,
  ): Promise<RequirementDefect | null> {
    const parsed = UpdateRequirementDefectInputSchema.parse(input);
    const key = `${parsed.orgId}:${parsed.defectId}`;
    const current = this.defects.get(key);
    if (!current) return null;
    const attachments =
      parsed.attachments === undefined
        ? current.attachments.map((attachment) => ({ ...attachment }))
        : validateAttachmentLimit([], parsed.attachments, true);
    const updated: RequirementDefect = {
      ...current,
      title: parsed.title ?? current.title,
      description: parsed.description ?? current.description,
      priority: parsed.priority ?? current.priority,
      status: parsed.status ?? current.status,
      attachments,
      linkedIssueIntakeId:
        parsed.linkedIssueIntakeId === undefined
          ? current.linkedIssueIntakeId
          : parsed.linkedIssueIntakeId,
      updatedAt: new Date().toISOString(),
    };
    this.defects.set(key, updated);
    return cloneDefect(updated);
  }

  async appendDefectAttachments(
    input: AppendRequirementDefectAttachmentsInput,
  ): Promise<RequirementDefect> {
    const parsed = AppendRequirementDefectAttachmentsInputSchema.parse(input);
    const key = `${parsed.orgId}:${parsed.defectId}`;
    const current = this.defects.get(key);
    if (!current) throw new Error(`Requirement defect not found: ${parsed.defectId}`);
    const attachments = validateAttachmentLimit(
      current.attachments,
      parsed.attachments,
      false,
    );
    const updated: RequirementDefect = {
      ...current,
      attachments,
      updatedAt: new Date().toISOString(),
    };
    this.defects.set(key, updated);
    return cloneDefect(updated);
  }

  async createComment(input: CreateRequirementCommentInput): Promise<RequirementComment> {
    const parsed = CreateRequirementCommentInputSchema.parse(input);
    const requirement = this.requirements.get(`${parsed.orgId}:${parsed.requirementId}`);
    if (!requirement) throw new Error(`Requirement not found: ${parsed.requirementId}`);
    const snapshotId = parsed.snapshotId ?? null;
    const defectId = parsed.defectId ?? null;
    if (snapshotId) {
      const snapshot = this.snapshots.get(`${parsed.orgId}:${snapshotId}`);
      if (!snapshot || snapshot.requirementId !== parsed.requirementId) {
        throw new RequirementConflictError(
          'Comment snapshot does not belong to the requirement',
          'INVALID_TARGET',
        );
      }
    }
    if (defectId) {
      const defect = this.defects.get(`${parsed.orgId}:${defectId}`);
      if (!defect || defect.requirementId !== parsed.requirementId) {
        throw new RequirementConflictError(
          'Comment defect does not belong to the requirement',
          'INVALID_TARGET',
        );
      }
    }
    const parentId = parsed.parentId ?? null;
    const parent = parentId
      ? this.comments.get(`${parsed.orgId}:${parentId}`)
      : undefined;
    if (parentId) {
      if (
        !parent ||
        parent.parentId !== null ||
        parent.targetKind !== 'snapshot_section' ||
        parent.requirementId !== parsed.requirementId ||
        parent.snapshotId !== snapshotId
      ) {
        throw new RequirementConflictError(
          'Replies must target the same section and cannot nest',
          'SINGLE_LEVEL_REPLY',
        );
      }
    }
    const now = new Date().toISOString();
    const comment: RequirementComment = {
      orgId: parsed.orgId,
      id: parsed.id ?? crypto.randomUUID(),
      targetKind: parsed.targetKind,
      snapshotId,
      requirementId: parsed.requirementId,
      defectId,
      parentId,
      documentPath: parsed.documentPath ?? '',
      sectionAnchor: parsed.sectionAnchor ?? '',
      sectionTitle: parsed.sectionTitle ?? '',
      quote: parentId ? '' : parsed.quote ?? '',
      body: parsed.body,
      attachments: (parsed.attachments ?? []).map((attachment) => ({ ...attachment })),
      resolved: false,
      resolvedByUserId: null,
      resolvedAt: null,
      authorUserId: parsed.authorUserId,
      editedAt: null,
      createdAt: now,
    };
    this.comments.set(`${comment.orgId}:${comment.id}`, comment);
    return cloneComment(comment);
  }

  async getComment(orgId: string, commentId: string): Promise<RequirementComment | null> {
    const comment = this.comments.get(`${orgId}:${commentId}`);
    return comment ? cloneComment(comment) : null;
  }

  async listComments(
    orgId: string,
    options: ListRequirementCommentsOptions = {},
  ): Promise<RequirementComment[]> {
    return [...this.comments.values()]
      .filter(
        (comment) =>
          comment.orgId === orgId &&
          (!options.snapshotId || comment.snapshotId === options.snapshotId) &&
          (!options.defectId || comment.defectId === options.defectId),
      )
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
      .map(cloneComment);
  }

  async updateComment(
    input: UpdateRequirementCommentInput,
  ): Promise<RequirementComment | null> {
    const parsed = UpdateRequirementCommentInputSchema.parse(input);
    const key = `${parsed.orgId}:${parsed.commentId}`;
    const current = this.comments.get(key);
    if (!current) return null;
    const quote = parsed.quote ?? current.quote;
    const resolved = parsed.resolved ?? current.resolved;
    if (current.parentId !== null && (quote !== '' || resolved)) {
      throw new RequirementConflictError(
        'Replies cannot carry a quote or resolved state',
        'SINGLE_LEVEL_REPLY',
      );
    }
    const resolvedByUserId =
      resolved === false ? null : parsed.resolvedByUserId ?? current.resolvedByUserId;
    const resolvedAt =
      resolved === false
        ? null
        : parsed.resolvedAt ?? current.resolvedAt ?? new Date().toISOString();
    if (resolved && !resolvedByUserId) {
      throw new Error('resolvedByUserId is required to resolve a comment');
    }
    const updated: RequirementComment = {
      ...current,
      body: parsed.body ?? current.body,
      quote,
      attachments:
        parsed.attachments === undefined
          ? current.attachments.map((attachment) => ({ ...attachment }))
          : parsed.attachments.map((attachment) => ({ ...attachment })),
      resolved,
      resolvedByUserId,
      resolvedAt,
      editedAt: parsed.editedAt ?? new Date().toISOString(),
    };
    this.comments.set(key, updated);
    return cloneComment(updated);
  }

  async deleteComment(orgId: string, commentId: string): Promise<boolean> {
    const key = `${orgId}:${commentId}`;
    const existed = this.comments.delete(key);
    if (existed) {
      for (const [k, c] of this.comments.entries()) {
        if (c.orgId === orgId && c.parentId === commentId) {
          this.comments.delete(k);
        }
      }
    }
    return existed;
  }
}

export function createRequirementRepository(pool?: Pool): RequirementRepository {
  return pool ? new PgRequirementRepository(pool) : new InMemoryRequirementRepository();
}
