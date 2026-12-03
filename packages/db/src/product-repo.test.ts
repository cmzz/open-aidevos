import type { Pool, PoolClient } from 'pg';
import { describe, expect, it } from 'vitest';
import {
  InMemoryProductRepository,
  PgProductRepository,
} from './product-repo.js';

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

function createProductRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    org_id: '00000000-0000-4000-8000-000000000001',
    id: '00000000-0000-4000-8000-000000000010',
    slug: 'delivery-platform',
    name: 'Delivery Platform',
    business_line: 'platform',
    version_policy: { channel: 'stable' },
    settings: { visibility: 'internal' },
    archived: false,
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

function createMemberRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    org_id: '00000000-0000-4000-8000-000000000001',
    product_id: '00000000-0000-4000-8000-000000000010',
    project_id: '00000000-0000-4000-8000-000000000020',
    repo_role: 'api-contract',
    contract_paths: ['openapi/*.yaml'],
    default_workflow_slug: 'contract-first',
    created_at: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

function createEdgeRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    org_id: '00000000-0000-4000-8000-000000000001',
    product_id: '00000000-0000-4000-8000-000000000010',
    upstream_project_id: '00000000-0000-4000-8000-000000000020',
    downstream_project_id: '00000000-0000-4000-8000-000000000021',
    contract_kind: 'openapi',
    created_at: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('PgProductRepository', () => {
  it('runs product reads and writes through org-scoped transactions', async () => {
    const { pool, queries } = createTestPool((sql) => {
      if (sql.startsWith('select * from products where org_id = $1 and id = $2')) {
        return queryResult([createProductRow()]);
      }
      if (sql.startsWith('select * from product_projects')) {
        return queryResult([
          createMemberRow(),
          createMemberRow({
            project_id: '00000000-0000-4000-8000-000000000021',
            repo_role: 'frontend',
            contract_paths: [],
            default_workflow_slug: null,
          }),
        ]);
      }
      if (sql.startsWith('select * from product_repo_edges')) {
        return queryResult([createEdgeRow()]);
      }
      if (sql.startsWith('insert into products')) {
        return queryResult([createProductRow()]);
      }
      if (sql.startsWith('update products')) {
        return queryResult([
          createProductRow({ name: 'Delivery Platform 2', updated_at: '2026-12-02T00:00:00.000Z' }),
        ]);
      }
      throw new Error(`Unexpected query: ${sql}`);
    });
    const repository = new PgProductRepository(pool);
    const orgId = '00000000-0000-4000-8000-000000000001';

    const created = await repository.createProduct({
      orgId,
      slug: 'delivery-platform',
      name: 'Delivery Platform',
    });
    const topology = await repository.getProduct(
      orgId,
      '00000000-0000-4000-8000-000000000010',
    );
    const updated = await repository.updateProduct({
      orgId,
      productId: '00000000-0000-4000-8000-000000000010',
      name: 'Delivery Platform 2',
    });

    expect(created.name).toBe('Delivery Platform');
    expect(topology?.waves).toEqual([
      ['00000000-0000-4000-8000-000000000020'],
      ['00000000-0000-4000-8000-000000000021'],
    ]);
    expect(updated?.name).toBe('Delivery Platform 2');

    const orgSettings = queries.filter((query) =>
      query.sql.startsWith('select set_config('),
    );
    expect(orgSettings).toHaveLength(3);
    for (const setting of orgSettings) {
      expect(setting.params).toEqual([orgId]);
    }
    expect(queries.filter((query) => query.sql === 'commit')).toHaveLength(3);
  });

  it('upserts members and atomically replaces only the product edge set', async () => {
    const { pool, queries } = createTestPool((sql) => {
      if (sql.startsWith('insert into product_projects')) {
        return queryResult([createMemberRow()]);
      }
      if (sql.startsWith('select id from products')) {
        return queryResult([{ id: '00000000-0000-4000-8000-000000000010' }]);
      }
      if (sql.startsWith('select project_id from product_projects')) {
        return queryResult([
          { project_id: '00000000-0000-4000-8000-000000000020' },
          { project_id: '00000000-0000-4000-8000-000000000021' },
        ]);
      }
      if (sql.startsWith('delete from product_repo_edges')) {
        return queryResult();
      }
      if (sql.startsWith('insert into product_repo_edges')) {
        return queryResult([createEdgeRow()]);
      }
      if (sql.startsWith('select * from product_repo_edges')) {
        return queryResult([createEdgeRow()]);
      }
      throw new Error(`Unexpected query: ${sql}`);
    });
    const repository = new PgProductRepository(pool);
    const orgId = '00000000-0000-4000-8000-000000000001';
    const productId = '00000000-0000-4000-8000-000000000010';

    const member = await repository.upsertMember({
      orgId,
      productId,
      projectId: '00000000-0000-4000-8000-000000000020',
      repoRole: 'api-contract',
      contractPaths: ['openapi/*.yaml'],
      defaultWorkflowSlug: 'contract-first',
    });
    const edges = await repository.replaceEdges({
      orgId,
      productId,
      edges: [
        {
          upstreamProjectId: '00000000-0000-4000-8000-000000000020',
          downstreamProjectId: '00000000-0000-4000-8000-000000000021',
          contractKind: 'openapi',
        },
      ],
    });

    expect(member.contractPaths).toEqual(['openapi/*.yaml']);
    expect(edges).toHaveLength(1);
    expect(queries.some((query) => query.sql.startsWith('delete from product_repo_edges'))).toBe(true);
    expect(queries.some((query) => query.sql.startsWith('insert into product_repo_edges'))).toBe(true);
    expect(queries.filter((query) => query.sql === 'commit')).toHaveLength(2);
  });

  it('rolls back edge replacement when an insert fails', async () => {
    const failure = new Error('insert failed');
    const { pool, queries } = createTestPool((sql) => {
      if (sql.startsWith('select id from products')) {
        return queryResult([{ id: '00000000-0000-4000-8000-000000000010' }]);
      }
      if (sql.startsWith('select project_id from product_projects')) {
        return queryResult([
          { project_id: '00000000-0000-4000-8000-000000000020' },
          { project_id: '00000000-0000-4000-8000-000000000021' },
        ]);
      }
      if (sql.startsWith('delete from product_repo_edges')) {
        return queryResult();
      }
      if (sql.startsWith('insert into product_repo_edges')) {
        throw failure;
      }
      throw new Error(`Unexpected query: ${sql}`);
    });
    const repository = new PgProductRepository(pool);

    await expect(
      repository.replaceEdges(
        '00000000-0000-4000-8000-000000000001',
        '00000000-0000-4000-8000-000000000010',
        [
          {
            upstreamProjectId: '00000000-0000-4000-8000-000000000020',
            downstreamProjectId: '00000000-0000-4000-8000-000000000021',
            contractKind: 'openapi',
          },
        ],
      ),
    ).rejects.toBe(failure);

    expect(queries.some((query) => query.sql === 'rollback')).toBe(true);
    expect(queries.some((query) => query.sql === 'commit')).toBe(false);
  });
});

describe('InMemoryProductRepository', () => {
  it('isolates organizations and cascades member edge removal', async () => {
    const repository = new InMemoryProductRepository();
    const orgA = 'org-a';
    const orgB = 'org-b';
    const productA = await repository.createProduct({
      orgId: orgA,
      id: 'product-a',
      slug: 'product-a',
      name: 'Product A',
    });
    await repository.createProduct({
      orgId: orgB,
      id: 'product-b',
      slug: 'product-b',
      name: 'Product B',
    });

    await repository.upsertMember({
      orgId: orgA,
      productId: productA.id,
      projectId: 'project-api',
      repoRole: 'api-contract',
    });
    await repository.upsertMember({
      orgId: orgA,
      productId: productA.id,
      projectId: 'project-web',
      repoRole: 'frontend',
    });
    await repository.replaceEdges(orgA, productA.id, [
      {
        upstreamProjectId: 'project-api',
        downstreamProjectId: 'project-web',
        contractKind: 'openapi',
      },
    ]);

    expect(await repository.listProducts(orgA)).toHaveLength(1);
    expect(await repository.listProducts(orgB)).toHaveLength(1);
    expect(await repository.getProduct(orgB, productA.id)).toBeNull();
    expect(await repository.getProduct(orgA, productA.id)).toMatchObject({
      waves: [['project-api'], ['project-web']],
    });

    expect(
      await repository.removeMember(orgA, productA.id, 'project-api'),
    ).toBe(true);
    expect((await repository.getProduct(orgA, productA.id))?.edges).toEqual([]);
  });

  it('rejects unknown members before replacing the current edge set', async () => {
    const repository = new InMemoryProductRepository();
    const product = await repository.createProduct({
      orgId: 'org-a',
      id: 'product-a',
      slug: 'product-a',
      name: 'Product A',
    });
    await repository.upsertMember({
      orgId: 'org-a',
      productId: product.id,
      projectId: 'project-api',
      repoRole: 'api-contract',
    });
    await repository.upsertMember({
      orgId: 'org-a',
      productId: product.id,
      projectId: 'project-web',
      repoRole: 'frontend',
    });
    await repository.replaceEdges('org-a', product.id, [
      {
        upstreamProjectId: 'project-api',
        downstreamProjectId: 'project-web',
        contractKind: 'openapi',
      },
    ]);

    await expect(
      repository.replaceEdges('org-a', product.id, [
        {
          upstreamProjectId: 'project-api',
          downstreamProjectId: 'project-unknown',
          contractKind: 'api',
        },
      ]),
    ).rejects.toThrow('Unknown product member: project-unknown');

    expect((await repository.getProduct('org-a', product.id))?.edges).toHaveLength(1);
  });
});
