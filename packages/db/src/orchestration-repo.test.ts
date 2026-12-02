import type { Pool, PoolClient } from 'pg';
import { describe, expect, it } from 'vitest';
import {
  collectDownstreamTaskIds,
  PgOrchestrationRepository,
  serializePgJsonb,
  type TaskEdgeConnection,
} from './orchestration-repo.js';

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

function createRunRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    project_id: '00000000-0000-4000-8000-000000000002',
    spec_id: '00000000-0000-4000-8000-000000000003',
    template_id: '00000000-0000-4000-8000-000000000004',
    request_key: 'request-1',
    input_sha: 'a'.repeat(64),
    target_ref: 'refs/heads/main',
    source_ref: null,
    base_sha: 'b'.repeat(40),
    head_sha: null,
    diff_sha: null,
    generation: 2,
    state: 'running',
    policy_snapshot: {},
    rework_left: 2,
    deadline_at: '2030-01-01T00:00:00.000Z',
    created_at: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function createTaskRow(): Record<string, unknown> {
  return {
    id: '00000000-0000-4000-8000-000000000010',
    run_id: '00000000-0000-4000-8000-000000000001',
    node_key: 'lint_spec',
    generation: 2,
    kind: 'script',
    state: 'running',
    input: {},
    output: null,
    failure_code: null,
    available_at: '2026-01-01T00:00:00.000Z',
    lease_epoch: 3,
    lease_owner: 'worker-1',
    lease_until: '2030-01-01T00:00:00.000Z',
    attempt_no: 1,
    max_attempts: 3,
  };
}

describe('serializePgJsonb', () => {
  it('strips NUL characters recursively from strings, arrays, and keys', () => {
    const serialized = serializePgJsonb({
      [`outer\0Key`]: {
        [`nested\0Key`]: [
          `array\0Value`,
          { [`deep\0Key`]: `deep\0Value` },
        ],
      },
      preserved: 'value',
    });

    expect(serialized).not.toContain('\0');
    expect(serialized).not.toContain('\\u0000');
    expect(JSON.parse(serialized)).toEqual({
      outerKey: {
        nestedKey: [
          'arrayValue',
          { deepKey: 'deepValue' },
        ],
      },
      preserved: 'value',
    });
  });
});

describe('collectDownstreamTaskIds', () => {
  it('walks only success-edge descendants from the loop target', () => {
    const edges: TaskEdgeConnection[] = [
      { fromTask: 'investigate', toTask: 'author_spec', kind: 'success' },
      { fromTask: 'author_spec', toTask: 'lint_spec', kind: 'success' },
      { fromTask: 'author_spec', toTask: 'verify_spec', kind: 'success' },
      { fromTask: 'lint_spec', toTask: 'cross_review', kind: 'success' },
      { fromTask: 'verify_spec', toTask: 'cross_review', kind: 'success' },
      { fromTask: 'cross_review', toTask: 'publish', kind: 'success' },
      { fromTask: 'lint_spec', toTask: 'unrelated', kind: 'failure_loop' },
      { fromTask: 'sibling', toTask: 'sibling_next', kind: 'success' },
    ];

    expect(collectDownstreamTaskIds('author_spec', edges)).toEqual([
      'author_spec',
      'lint_spec',
      'verify_spec',
      'cross_review',
      'publish',
    ]);
  });
});

describe('PgOrchestrationRepository.completeTaskFenced', () => {
  it('resets only the loop target and its downstream success-edge reachability', async () => {
    const successEdges = [
      {
        from_task: '00000000-0000-4000-8000-000000000005',
        to_task: '00000000-0000-4000-8000-000000000006',
        kind: 'success',
      },
      {
        from_task: '00000000-0000-4000-8000-000000000006',
        to_task: '00000000-0000-4000-8000-000000000007',
        kind: 'success',
      },
      {
        from_task: '00000000-0000-4000-8000-000000000006',
        to_task: '00000000-0000-4000-8000-000000000008',
        kind: 'success',
      },
      {
        from_task: '00000000-0000-4000-8000-000000000001',
        to_task: '00000000-0000-4000-8000-000000000005',
        kind: 'success',
      },
      {
        from_task: '00000000-0000-4000-8000-000000000007',
        to_task: '00000000-0000-4000-8000-000000000009',
        kind: 'failure_loop',
      },
    ];
    const { pool, queries } = createTestPool((sql) => {
      if (sql.includes('select * from tasks') && sql.includes('for update')) {
        return queryResult([createTaskRow()]);
      }
      if (sql.includes('as valid')) {
        return queryResult([{ valid: true }]);
      }
      if (sql.includes('select * from runs') && sql.includes('for update')) {
        return queryResult([createRunRow()]);
      }
      if (sql.startsWith('delete from resource_locks')) {
        return queryResult();
      }
      if (sql.includes("set state = 'failed'") && sql.includes('failure_code = $4')) {
        return queryResult();
      }
      if (sql.includes("kind = 'failure_loop'") && sql.includes('limit 1')) {
        return queryResult([
          {
            to_task: '00000000-0000-4000-8000-000000000005',
            max_loops: 2,
            loops_used: 0,
          },
        ]);
      }
      if (sql.includes('set loops_used = loops_used + 1')) {
        return queryResult();
      }
      if (sql.includes('rework_left = rework_left - 1')) {
        return queryResult();
      }
      if (sql.includes('select from_task, to_task, kind from task_edges')) {
        return queryResult(successEdges);
      }
      if (sql.includes('state = case when id = $4')) {
        return queryResult();
      }
      if (sql.includes('select * from runs')) {
        return queryResult([
          createRunRow({
            generation: 3,
            rework_left: 1,
            state: 'running',
          }),
        ]);
      }

      throw new Error(`Unexpected query: ${sql}`);
    });
    const repository = new PgOrchestrationRepository(pool);

    const result = await repository.completeTaskFenced({
      orgId: '00000000-0000-4000-8000-000000000000',
      runId: '00000000-0000-4000-8000-000000000001',
      taskId: '00000000-0000-4000-8000-000000000010',
      generation: 2,
      leaseEpoch: 3,
      leaseOwner: 'worker-1',
      status: 'failed',
      failureCode: 'verification_failed',
    });

    if (!result.ok) throw new Error(result.reason);
    expect(result.action).toBe('rework_loop');
    expect(result.run.generation).toBe(3);

    const resetQuery = queries.find((query) => query.sql.includes('state = case when id = $4'));
    expect(resetQuery).toBeDefined();
    expect(resetQuery?.sql).toContain('id = any($5::uuid[])');
    expect(resetQuery?.params).toEqual([
      '00000000-0000-4000-8000-000000000000',
      '00000000-0000-4000-8000-000000000001',
      3,
      '00000000-0000-4000-8000-000000000005',
      [
        '00000000-0000-4000-8000-000000000005',
        '00000000-0000-4000-8000-000000000006',
        '00000000-0000-4000-8000-000000000007',
        '00000000-0000-4000-8000-000000000008',
      ],
    ]);
  });

  it('fails policy_denied immediately without consuming rework or resetting tasks', async () => {
    const { pool, queries } = createTestPool((sql) => {
      if (sql.includes('select * from tasks') && sql.includes('for update')) {
        return queryResult([createTaskRow()]);
      }
      if (sql.includes('as valid')) {
        return queryResult([{ valid: true }]);
      }
      if (sql.includes('select * from runs') && sql.includes('for update')) {
        return queryResult([createRunRow()]);
      }
      if (sql.startsWith('delete from resource_locks')) {
        return queryResult();
      }
      if (sql.includes("set state = 'failed'") && sql.includes('failure_code = $4')) {
        return queryResult();
      }
      if (sql === "update runs set state = 'failed' where org_id = $1 and id = $2") {
        return queryResult();
      }
      if (sql.includes('select * from runs')) {
        return queryResult([
          createRunRow({
            state: 'failed',
            rework_left: 2,
          }),
        ]);
      }

      throw new Error(`Unexpected policy-denied query: ${sql}`);
    });
    const repository = new PgOrchestrationRepository(pool);

    const result = await repository.completeTaskFenced({
      orgId: '00000000-0000-4000-8000-000000000000',
      runId: '00000000-0000-4000-8000-000000000001',
      taskId: '00000000-0000-4000-8000-000000000010',
      generation: 2,
      leaseEpoch: 3,
      leaseOwner: 'worker-1',
      status: 'failed',
      failureCode: 'policy_denied:immutable_path_tamper',
    });

    if (!result.ok) throw new Error(result.reason);
    expect(result.action).toBe('failed');
    expect(result.run.state).toBe('failed');
    expect(result.run.reworkLeft).toBe(2);
    expect(queries.some((query) => query.sql.includes("kind = 'failure_loop'"))).toBe(false);
    expect(queries.some((query) => query.sql.includes('rework_left = rework_left - 1'))).toBe(false);
    expect(queries.some((query) => query.sql.includes('state = case when id = $4'))).toBe(false);
  });
});
