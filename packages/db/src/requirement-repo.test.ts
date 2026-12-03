import type { Pool, PoolClient } from 'pg';
import { describe, expect, it } from 'vitest';
import type {
  CreateRequirementSnapshotInput,
  RequirementAttachment,
} from '@aidevos-open/contracts';
import {
  InMemoryRequirementRepository,
  PgRequirementRepository,
  RequirementConflictError,
} from './requirement-repo.js';

interface ExecutedQuery {
  sql: string;
  params: readonly unknown[];
}

interface QueryResultLike {
  rows: Record<string, unknown>[];
  rowCount: number;
}

type QueryHandler = (sql: string, params: readonly unknown[]) => QueryResultLike;

function normalizeSql(sql: string): string {
  return sql.replace(/\s+/g, ' ').trim().toLowerCase();
}

function queryResult(rows: Record<string, unknown>[] = []): QueryResultLike {
  return {
    rows,
    rowCount: rows.length,
  };
}

function createTestPool(handler: QueryHandler): {
  pool: Pool;
  queries: ExecutedQuery[];
} {
  const queries: ExecutedQuery[] = [];
  const query = async (sql: unknown, params: unknown[] = []): Promise<QueryResultLike> => {
    const normalized = normalizeSql(String(sql));
    queries.push({ sql: normalized, params });
    if (
      normalized === 'begin' ||
      normalized === 'commit' ||
      normalized === 'rollback' ||
      normalized.startsWith('select set_config(')
    ) {
      return queryResult();
    }
    return handler(normalized, params);
  };
  const client = {
    query,
    release() {
      return;
    },
  } as unknown as PoolClient;
  const pool = {
    connect: async () => client,
  } as unknown as Pool;
  return { pool, queries };
}

const orgId = 'org-a';
const productId = 'product-a';
const requirementId = 'requirement-a';
const snapshotSha = 'a'.repeat(64);
const nextSnapshotSha = 'b'.repeat(64);
const actorUserId = 'user-a';

function createAttachment(index: number): RequirementAttachment {
  return {
    id: `attachment-${index}`,
    objectUri: `objects://requirements/attachment-${index}`,
    sha256: index.toString(16).padStart(64, '0'),
    filename: `attachment-${index}.png`,
    contentType: 'image/png',
    sizeBytes: 1024 + index,
  };
}

function createSnapshotInput(
  id: string,
  requestId: string,
  overrides: Partial<CreateRequirementSnapshotInput> = {},
): CreateRequirementSnapshotInput {
  return {
    orgId,
    requirementId,
    id,
    requestId,
    versionLabel: `v${id}`,
    baseSnapshotId: null,
    snapshotSha,
    manifestUri: `objects://requirements/${id}/manifest.json`,
    entryPrdPath: 'docs/prd.md',
    submittedByUserId: actorUserId,
    ...overrides,
  };
}

function createRequirementRow(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    org_id: orgId,
    product_id: productId,
    id: requirementId,
    slug: 'checkout-recovery',
    status: 'confirmed',
    latest_version_label: 'v1',
    latest_snapshot_id: 'snapshot-1',
    confirmed_snapshot_id: 'snapshot-1',
    archived: false,
    notes: 'Recover failed checkout sessions',
    module: 'checkout',
    business_tags: ['payments'],
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

function createSnapshotRow(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    org_id: orgId,
    requirement_id: requirementId,
    id: 'snapshot-1',
    request_id: 'request-1',
    version_label: 'v1',
    base_snapshot_id: null,
    snapshot_sha: snapshotSha,
    manifest_uri: 'objects://requirements/snapshot-1/manifest.json',
    ai_context_uri: 'objects://requirements/snapshot-1/ai-context.json',
    entry_prd_path: 'docs/prd.md',
    entry_demo_path: 'demo/index.html',
    files_manifest: [
      {
        path: 'docs/prd.md',
        objectUri: 'objects://requirements/snapshot-1/prd.md',
        sha256: snapshotSha,
        contentType: 'text/markdown',
        sizeBytes: 2048,
      },
    ],
    change_summary: 'Initial requirement',
    change_reason: 'Bootstrap',
    source: 'api',
    warnings: [],
    changed_sections: [{ title: 'Recovery' }],
    submitted_by_user_id: actorUserId,
    created_at: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

function createDefectRow(
  attachments: RequirementAttachment[],
): Record<string, unknown> {
  return {
    org_id: orgId,
    requirement_id: requirementId,
    id: 'defect-1',
    snapshot_id: 'snapshot-1',
    title: 'Retry action is unavailable',
    description: 'The action disappears after a failed retry.',
    priority: 'P1',
    status: 'open',
    attachments,
    linked_issue_intake_id: null,
    created_by_user_id: actorUserId,
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-01T00:00:00.000Z',
  };
}

describe('InMemoryRequirementRepository requirement snapshots', () => {
  it('resets confirmation on publication and enforces CAS and request idempotency', async () => {
    const repository = new InMemoryRequirementRepository();
    await repository.createRequirement({
      orgId,
      productId,
      id: requirementId,
      slug: 'checkout-recovery',
      module: 'checkout',
      businessTags: ['payments'],
    });

    const firstInput = createSnapshotInput('snapshot-1', 'request-1');
    const first = await repository.publishSnapshot(firstInput);
    expect(first.id).toBe('snapshot-1');
    await repository.confirmSnapshot({
      orgId,
      snapshotId: first.id,
      snapshotSha,
      actorUserId,
    });
    expect((await repository.getRequirement(orgId, requirementId))?.confirmedSnapshotId).toBe(
      first.id,
    );

    const secondInput = createSnapshotInput('snapshot-2', 'request-2', {
      versionLabel: 'v2',
      baseSnapshotId: 'snapshot-1',
      snapshotSha: nextSnapshotSha,
    });
    const second = await repository.publishSnapshot(secondInput);
    const afterPublish = await repository.getRequirement(orgId, requirementId);
    expect(afterPublish?.latestSnapshotId).toBe(second.id);
    expect(afterPublish?.confirmedSnapshotId).toBeNull();

    await expect(
      repository.publishSnapshot(
        createSnapshotInput('snapshot-stale', 'request-stale', {
          baseSnapshotId: 'snapshot-1',
          snapshotSha: 'c'.repeat(64),
        }),
      ),
    ).rejects.toMatchObject({
      reason: 'STALE_BASE_SNAPSHOT',
    });

    const replay = await repository.publishSnapshot(secondInput);
    expect(replay.id).toBe(second.id);
    expect((await repository.listSnapshots(orgId, requirementId))).toHaveLength(2);

    await expect(
      repository.publishSnapshot({
        ...secondInput,
        snapshotSha: 'd'.repeat(64),
      }),
    ).rejects.toMatchObject({
      reason: 'REQUEST_ID_SNAPSHOT_SHA_MISMATCH',
    });
  });

  it('uses baseSnapshotId for requirement metadata CAS', async () => {
    const repository = new InMemoryRequirementRepository();
    await repository.createRequirement({
      orgId,
      productId,
      id: requirementId,
      slug: 'checkout-recovery',
    });
    await repository.publishSnapshot(createSnapshotInput('snapshot-1', 'request-1'));

    await expect(
      repository.updateRequirement({
        orgId,
        requirementId,
        baseSnapshotId: 'missing',
        notes: 'stale',
      }),
    ).rejects.toMatchObject({ reason: 'STALE_BASE_SNAPSHOT' });

    const updated = await repository.updateRequirement({
      orgId,
      requirementId,
      baseSnapshotId: 'snapshot-1',
      notes: 'accepted',
    });
    expect(updated?.notes).toBe('accepted');
  });
});

describe('InMemoryRequirementRepository comments and defects', () => {
  it('allows one reply level on section comments but rejects nested replies', async () => {
    const repository = new InMemoryRequirementRepository();
    await repository.createRequirement({
      orgId,
      productId,
      id: requirementId,
      slug: 'checkout-recovery',
    });
    await repository.publishSnapshot(createSnapshotInput('snapshot-1', 'request-1'));
    const root = await repository.createComment({
      orgId,
      requirementId,
      targetKind: 'snapshot_section',
      snapshotId: 'snapshot-1',
      documentPath: 'docs/prd.md',
      sectionAnchor: '#recovery',
      sectionTitle: 'Recovery',
      quote: 'retry action',
      body: 'Please clarify the retry limit.',
      authorUserId: actorUserId,
    });
    const reply = await repository.createComment({
      orgId,
      requirementId,
      targetKind: 'snapshot_section',
      snapshotId: 'snapshot-1',
      parentId: root.id,
      body: 'The limit is three attempts.',
      authorUserId: actorUserId,
    });
    expect(reply.parentId).toBe(root.id);
    expect(reply.quote).toBe('');

    await expect(
      repository.createComment({
        orgId,
        requirementId,
        targetKind: 'snapshot_section',
        snapshotId: 'snapshot-1',
        parentId: reply.id,
        body: 'Nested replies are forbidden.',
        authorUserId: actorUserId,
      }),
    ).rejects.toMatchObject({ reason: 'SINGLE_LEVEL_REPLY' });

    await expect(
      repository.updateComment({
        orgId,
        commentId: reply.id,
        resolved: true,
        resolvedByUserId: actorUserId,
      }),
    ).rejects.toMatchObject({ reason: 'SINGLE_LEVEL_REPLY' });
  });

  it('caps defect attachments at eight without partially mutating them', async () => {
    const repository = new InMemoryRequirementRepository();
    await repository.createRequirement({
      orgId,
      productId,
      id: requirementId,
      slug: 'checkout-recovery',
    });
    await repository.publishSnapshot(createSnapshotInput('snapshot-1', 'request-1'));
    const attachments = Array.from({ length: 8 }, (_, index) => createAttachment(index));
    const defect = await repository.createDefect({
      orgId,
      requirementId,
      snapshotId: 'snapshot-1',
      id: 'defect-1',
      title: 'Retry action is unavailable',
      attachments,
      createdByUserId: actorUserId,
    });

    await expect(
      repository.appendDefectAttachments({
        orgId,
        defectId: defect.id,
        attachments: [createAttachment(8)],
      }),
    ).rejects.toMatchObject({ reason: 'ATTACHMENT_LIMIT' });
    expect((await repository.getDefect(orgId, defect.id))?.attachments).toHaveLength(8);

    await expect(
      repository.updateDefect({
        orgId,
        defectId: defect.id,
        attachments: [...attachments, createAttachment(8)],
      }),
    ).rejects.toMatchObject({ reason: 'ATTACHMENT_LIMIT' });
    expect((await repository.getDefect(orgId, defect.id))?.attachments).toHaveLength(8);
  });

  it('keeps requirement state isolated between organizations', async () => {
    const repository = new InMemoryRequirementRepository();
    await repository.createRequirement({
      orgId,
      productId,
      id: requirementId,
      slug: 'checkout-recovery',
    });

    expect(await repository.getRequirement('org-b', requirementId)).toBeNull();
    expect(await repository.listRequirements('org-b')).toEqual([]);
  });
});

describe('PgRequirementRepository transaction invariants', () => {
  it('binds reads to org transactions and commits mapped rows', async () => {
    const { pool, queries } = createTestPool((sql) => {
      if (sql.startsWith('select * from requirements where org_id = $1 and id = $2')) {
        return queryResult([createRequirementRow()]);
      }
      throw new Error(`Unexpected query: ${sql}`);
    });
    const repository = new PgRequirementRepository(pool);

    const requirement = await repository.getRequirement(orgId, requirementId);
    expect(requirement?.businessTags).toEqual(['payments']);
    expect(queries[0]?.sql).toBe('begin');
    expect(queries[1]).toMatchObject({
      sql: expect.stringContaining('select set_config('),
      params: [orgId],
    });
    expect(queries.at(-1)?.sql).toBe('commit');
  });

  it('rolls back a stale snapshot publication before inserting anything', async () => {
    const { pool, queries } = createTestPool((sql) => {
      if (sql.startsWith('select * from requirements where org_id = $1 and id = $2')) {
        return queryResult([createRequirementRow()]);
      }
      if (
        sql.startsWith(
          'select * from requirement_snapshots where org_id = $1 and requirement_id = $2 and request_id = $3',
        )
      ) {
        return queryResult();
      }
      throw new Error(`Unexpected query: ${sql}`);
    });
    const repository = new PgRequirementRepository(pool);

    await expect(
      repository.publishSnapshot(
        createSnapshotInput('snapshot-2', 'request-2', {
          baseSnapshotId: 'snapshot-0',
          snapshotSha: nextSnapshotSha,
        }),
      ),
    ).rejects.toMatchObject({ reason: 'STALE_BASE_SNAPSHOT' });
    expect(queries.some((query) => query.sql.startsWith('insert into requirement_snapshots'))).toBe(
      false,
    );
    expect(queries.some((query) => query.sql === 'rollback')).toBe(true);
    expect(queries.some((query) => query.sql === 'commit')).toBe(false);
  });

  it('locks defects for update and rejects the ninth attachment atomically', async () => {
    const attachments = Array.from({ length: 8 }, (_, index) => createAttachment(index));
    const { pool, queries } = createTestPool((sql) => {
      if (
        sql.startsWith(
          'select * from requirement_defects where org_id = $1 and id = $2 for update',
        )
      ) {
        return queryResult([createDefectRow(attachments)]);
      }
      throw new Error(`Unexpected query: ${sql}`);
    });
    const repository = new PgRequirementRepository(pool);

    await expect(
      repository.appendDefectAttachments({
        orgId,
        defectId: 'defect-1',
        attachments: [createAttachment(8)],
      }),
    ).rejects.toMatchObject({ reason: 'ATTACHMENT_LIMIT' });
    const lock = queries.find((query) =>
      query.sql.startsWith('select * from requirement_defects where org_id = $1 and id = $2'),
    );
    expect(lock?.sql).toContain('for update');
    expect(queries.some((query) => query.sql.startsWith('update requirement_defects'))).toBe(false);
    expect(queries.some((query) => query.sql === 'rollback')).toBe(true);
    expect(queries.some((query) => query.sql === 'commit')).toBe(false);
  });

  it('rejects confirmations that are not bound to the exact snapshot SHA', async () => {
    const { pool, queries } = createTestPool((sql) => {
      if (
        sql.startsWith(
          'select requirements.* from requirements join requirement_snapshots',
        )
      ) {
        return queryResult([createRequirementRow()]);
      }
      if (
        sql.startsWith(
          'select * from requirement_snapshots where org_id = $1 and id = $2 for update',
        )
      ) {
        return queryResult([createSnapshotRow()]);
      }
      throw new Error(`Unexpected query: ${sql}`);
    });
    const repository = new PgRequirementRepository(pool);

    await expect(
      repository.confirmSnapshot({
        orgId,
        snapshotId: 'snapshot-1',
        snapshotSha: 'f'.repeat(64),
        actorUserId,
      }),
    ).rejects.toBeInstanceOf(RequirementConflictError);
    expect(queries.some((query) => query.sql.startsWith('insert into requirement_confirmations'))).toBe(
      false,
    );
    expect(queries.some((query) => query.sql === 'rollback')).toBe(true);
    expect(queries.some((query) => query.sql === 'commit')).toBe(false);
  });
});
