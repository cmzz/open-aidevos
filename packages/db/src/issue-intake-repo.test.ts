import type { Pool, PoolClient } from 'pg';
import { describe, expect, it } from 'vitest';
import {
  PgIssueIntakeRepository,
  type UpsertIssueIntakeInput,
} from './issue-intake-repo.js';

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
    release: () => undefined,
  } as unknown as PoolClient;
  const pool = {
    connect: async () => client,
  } as unknown as Pool;

  return { pool, queries };
}

function createIntakeRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: '00000000-0000-4000-8000-000000000010',
    project_id: '00000000-0000-4000-8000-000000000002',
    source_kind: 'forge_issue',
    external_issue_id: 'issue-42',
    issue_number: '42',
    issue_url: 'https://forge.example/acme/repo/issues/42',
    title: 'Fixture fails intermittently',
    reserved_change_key: 'fix-fixture-race',
    profile: 'bugfix',
    phase: 'triage_queued',
    triage_comment_id: null,
    latest_issue_snapshot_sha: null,
    clarifications_left: 2,
    auto_impl_requested: false,
    metadata: { reporter: 'maintainer' },
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

function createUpsertInput(overrides: Partial<UpsertIssueIntakeInput> = {}): UpsertIssueIntakeInput {
  return {
    orgId: '00000000-0000-4000-8000-000000000001',
    id: '00000000-0000-4000-8000-000000000010',
    projectId: '00000000-0000-4000-8000-000000000002',
    sourceKind: 'forge_issue',
    externalIssueId: 'issue-42',
    issueNumber: '42',
    issueUrl: 'https://forge.example/acme/repo/issues/42',
    title: 'Fixture fails intermittently',
    reservedChangeKey: 'fix-fixture-race',
    profile: 'bugfix',
    phase: 'triage_queued',
    metadata: { reporter: 'maintainer' },
    ...overrides,
  };
}

describe('PgIssueIntakeRepository.upsertIntake', () => {
  it('upserts by external issue identity without replacing intake lifecycle state', async () => {
    const originalRow = createIntakeRow();
    const { pool, queries } = createTestPool((sql) => {
      if (sql.startsWith('insert into issue_intakes')) {
        return queryResult([originalRow]);
      }
      throw new Error(`Unexpected query: ${sql}`);
    });
    const repository = new PgIssueIntakeRepository(pool);

    const first = await repository.upsertIntake(createUpsertInput());
    const second = await repository.upsertIntake(
      createUpsertInput({
        id: '00000000-0000-4000-8000-000000000099',
        title: 'Fixture fails intermittently after retry',
        phase: 'investigating',
      }),
    );

    expect(first.id).toBe(originalRow.id);
    expect(second.id).toBe(originalRow.id);
    expect(second.phase).toBe('triage_queued');

    const upserts = queries.filter((query) => query.sql.startsWith('insert into issue_intakes'));
    expect(upserts).toHaveLength(2);
    expect(upserts[0]?.sql).toContain(
      'on conflict (org_id, project_id, source_kind, external_issue_id)',
    );
    expect(upserts[0]?.sql).not.toContain('id = excluded.id');
    expect(upserts[0]?.sql).not.toContain('phase = excluded.phase');
  });
});

describe('PgIssueIntakeRepository.transitionPhase', () => {
  it('uses an expected-phase compare-and-set and maps the updated row', async () => {
    const updatedRow = createIntakeRow({ phase: 'investigating' });
    const { pool, queries } = createTestPool((sql) => {
      if (sql.startsWith('update issue_intakes') && sql.includes('and phase = $3')) {
        return queryResult([updatedRow]);
      }
      throw new Error(`Unexpected query: ${sql}`);
    });
    const repository = new PgIssueIntakeRepository(pool);

    const result = await repository.transitionPhase({
      orgId: '00000000-0000-4000-8000-000000000001',
      intakeId: '00000000-0000-4000-8000-000000000010',
      expectedPhase: 'triage_queued',
      nextPhase: 'investigating',
    });

    expect(result?.phase).toBe('investigating');
    const transition = queries.find(
      (query) => query.sql.startsWith('update issue_intakes') && query.sql.includes('and phase = $3'),
    );
    expect(transition?.params).toEqual([
      '00000000-0000-4000-8000-000000000001',
      '00000000-0000-4000-8000-000000000010',
      'triage_queued',
      'investigating',
    ]);
  });

  it('returns null when another transition has already moved the intake', async () => {
    const { pool } = createTestPool((sql) => {
      if (sql.startsWith('update issue_intakes') && sql.includes('and phase = $3')) {
        return queryResult();
      }
      throw new Error(`Unexpected query: ${sql}`);
    });
    const repository = new PgIssueIntakeRepository(pool);

    const result = await repository.transitionPhase({
      orgId: '00000000-0000-4000-8000-000000000001',
      intakeId: '00000000-0000-4000-8000-000000000010',
      expectedPhase: 'triage_queued',
      nextPhase: 'investigating',
    });

    expect(result).toBeNull();
  });
});

describe('PgIssueIntakeRepository.reserveChangeKey', () => {
  it('propagates active reserved-key conflicts and rolls back atomically', async () => {
    const conflict = Object.assign(new Error('duplicate key value violates unique constraint'), {
      code: '23505',
    });
    const { pool, queries } = createTestPool((sql) => {
      if (sql.startsWith('update issue_intakes') && sql.includes('reserved_change_key = $3')) {
        throw conflict;
      }
      throw new Error(`Unexpected query: ${sql}`);
    });
    const repository = new PgIssueIntakeRepository(pool);

    await expect(
      repository.reserveChangeKey({
        orgId: '00000000-0000-4000-8000-000000000001',
        intakeId: '00000000-0000-4000-8000-000000000010',
        changeKey: 'already-active-key',
      }),
    ).rejects.toBe(conflict);

    expect(queries.some((query) => query.sql === 'rollback')).toBe(true);
    expect(queries.some((query) => query.sql === 'commit')).toBe(false);
    const reservation = queries.find(
      (query) => query.sql.startsWith('update issue_intakes') && query.sql.includes('reserved_change_key = $3'),
    );
    expect(reservation?.sql).toContain("and phase <> 'closed'");
    expect(reservation?.params).toEqual([
      '00000000-0000-4000-8000-000000000001',
      '00000000-0000-4000-8000-000000000010',
      'already-active-key',
    ]);
  });
});
