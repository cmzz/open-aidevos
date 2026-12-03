import crypto from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import {
  CreateProductInputSchema,
  ProductRepoEdgeInputSchema,
  UpdateProductInputSchema,
  UpsertProductMemberInputSchema,
  type CreateProductInput,
  type Product,
  type ProductContractKind,
  type ProductMember,
  type ProductRepoEdge,
  type ProductRepoEdgeInput,
  type ProductRepoRole,
  type ProductTopology,
  type UpdateProductInput,
  type UpsertProductMemberInput,
} from '@aidevos-open/contracts';
import { withOrgTransaction } from './index.js';

export interface ListProductsOptions {
  includeArchived?: boolean;
  businessLine?: string;
  q?: string;
  query?: string;
}

export interface ReplaceProductEdgesInput {
  orgId: string;
  productId: string;
  edges: readonly ProductRepoEdgeInput[];
}

export interface ProductRepository {
  listProducts(orgId: string, options?: ListProductsOptions): Promise<Product[]>;
  getProduct(orgId: string, productId: string): Promise<ProductTopology | null>;
  createProduct(input: CreateProductInput): Promise<Product>;
  updateProduct(input: UpdateProductInput): Promise<Product | null>;
  upsertMember(input: UpsertProductMemberInput): Promise<ProductMember>;
  removeMember(orgId: string, productId: string, projectId: string): Promise<boolean>;
  replaceEdges(input: ReplaceProductEdgesInput): Promise<ProductRepoEdge[]>;
  replaceEdges(
    orgId: string,
    productId: string,
    edges: readonly ProductRepoEdgeInput[],
  ): Promise<ProductRepoEdge[]>;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asJsonObject(value: unknown, fallback: Record<string, unknown>): Record<string, unknown> {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value);
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return fallback;
    }
  }
  return fallback;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === 'string');
}

function timestamp(value: unknown): string {
  return new Date(String(value)).toISOString();
}

function mapProduct(row: Record<string, unknown>): Product {
  return {
    orgId: String(row.org_id),
    id: String(row.id),
    slug: String(row.slug),
    name: String(row.name),
    businessLine: String(row.business_line ?? ''),
    versionPolicy: asJsonObject(row.version_policy, {}),
    settings: asJsonObject(row.settings, {}),
    archived: Boolean(row.archived),
    createdAt: timestamp(row.created_at),
    updatedAt: timestamp(row.updated_at),
  };
}

function mapMember(row: Record<string, unknown>): ProductMember {
  return {
    orgId: String(row.org_id),
    productId: String(row.product_id),
    projectId: String(row.project_id),
    repoRole: String(row.repo_role) as ProductRepoRole,
    contractPaths: asStringArray(row.contract_paths),
    defaultWorkflowSlug: row.default_workflow_slug
      ? String(row.default_workflow_slug)
      : null,
    createdAt: timestamp(row.created_at),
  };
}

function mapEdge(row: Record<string, unknown>): ProductRepoEdge {
  return {
    orgId: String(row.org_id),
    productId: String(row.product_id),
    upstreamProjectId: String(row.upstream_project_id),
    downstreamProjectId: String(row.downstream_project_id),
    contractKind: String(row.contract_kind) as ProductContractKind,
    createdAt: timestamp(row.created_at),
  };
}

function compareIds(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function buildWaves(members: readonly ProductMember[], edges: readonly ProductRepoEdge[]): string[][] {
  const memberIds = [...new Set(members.map((member) => member.projectId))].sort(compareIds);
  const successors = new Map<string, Set<string>>();
  const indegrees = new Map<string, number>();
  for (const projectId of memberIds) {
    successors.set(projectId, new Set());
    indegrees.set(projectId, 0);
  }

  for (const edge of edges) {
    const nextProjectIds = successors.get(edge.upstreamProjectId);
    if (!nextProjectIds || nextProjectIds.has(edge.downstreamProjectId)) continue;
    nextProjectIds.add(edge.downstreamProjectId);
    indegrees.set(
      edge.downstreamProjectId,
      (indegrees.get(edge.downstreamProjectId) ?? 0) + 1,
    );
  }

  const waves: string[][] = [];
  let ready = memberIds.filter((projectId) => (indegrees.get(projectId) ?? 0) === 0);
  let processedCount = 0;

  while (ready.length > 0 && processedCount < memberIds.length) {
    const wave = [...ready].sort(compareIds);
    waves.push(wave);
    processedCount += wave.length;
    const nextReady: string[] = [];

    for (const projectId of wave) {
      for (const nextProjectId of [...(successors.get(projectId) ?? [])].sort(compareIds)) {
        const remaining = (indegrees.get(nextProjectId) ?? 0) - 1;
        indegrees.set(nextProjectId, remaining);
        if (remaining === 0) nextReady.push(nextProjectId);
      }
    }
    ready = nextReady;
  }

  return processedCount === memberIds.length ? waves : [];
}

function buildTopology(
  product: Product,
  members: readonly ProductMember[],
  edges: readonly ProductRepoEdge[],
): ProductTopology {
  const sortedMembers = [...members].sort(
    (left, right) => compareIds(left.projectId, right.projectId),
  );
  const sortedEdges = [...edges].sort(
    (left, right) =>
      compareIds(left.upstreamProjectId, right.upstreamProjectId) ||
      compareIds(left.downstreamProjectId, right.downstreamProjectId) ||
      compareIds(left.contractKind, right.contractKind),
  );
  return {
    product,
    members: sortedMembers,
    edges: sortedEdges,
    waves: buildWaves(sortedMembers, sortedEdges),
  };
}

function validateEdgeReplacement(
  memberProjectIds: readonly string[],
  edges: readonly ProductRepoEdgeInput[],
): ProductRepoEdgeInput[] {
  const parsedEdges = edges.map((edge) => ProductRepoEdgeInputSchema.parse(edge));
  const memberSet = new Set(memberProjectIds);
  const edgeKeys = new Set<string>();

  for (const edge of parsedEdges) {
    if (!memberSet.has(edge.upstreamProjectId)) {
      throw new Error(`Unknown product member: ${edge.upstreamProjectId}`);
    }
    if (!memberSet.has(edge.downstreamProjectId)) {
      throw new Error(`Unknown product member: ${edge.downstreamProjectId}`);
    }
    if (edge.upstreamProjectId === edge.downstreamProjectId) {
      throw new Error('Product topology edges cannot be self-loops');
    }
    const edgeKey = `${edge.upstreamProjectId}:${edge.downstreamProjectId}`;
    if (edgeKeys.has(edgeKey)) {
      throw new Error(`Duplicate product topology edge: ${edgeKey}`);
    }
    edgeKeys.add(edgeKey);
  }

  return parsedEdges;
}

function stripNulCharacters(value: unknown): unknown {
  if (typeof value === 'string') {
    return value.replace(/\0/g, '');
  }
  if (Array.isArray(value)) {
    return value.map(stripNulCharacters);
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, nestedValue]) => [
        key.replace(/\0/g, ''),
        stripNulCharacters(nestedValue),
      ]),
    );
  }
  return value;
}

function serializeJsonb(value: unknown): string {
  return JSON.stringify(stripNulCharacters(value)) ?? 'null';
}

function createConflictError(): Error {
  return Object.assign(new Error('Product slug already exists in organization'), {
    code: '23505',
  });
}

function requireProductRow(row: Record<string, unknown> | undefined): Product {
  if (!row) throw new Error('Product was not updated');
  return mapProduct(row);
}

export class PgProductRepository implements ProductRepository {
  constructor(private readonly pool: Pool) {}

  async listProducts(orgId: string, options: ListProductsOptions = {}): Promise<Product[]> {
    return withOrgTransaction(this.pool, orgId, async (client) => {
      const conditions = ['org_id = $1'];
      const params: unknown[] = [orgId];

      if (!options.includeArchived) {
        conditions.push('archived = false');
      }
      if (options.businessLine !== undefined) {
        params.push(options.businessLine);
        conditions.push(`business_line = $${params.length}`);
      }
      const search = options.q ?? options.query;
      if (search) {
        params.push(`%${search}%`);
        conditions.push(`(name ILIKE $${params.length} OR slug ILIKE $${params.length})`);
      }

      const result = await client.query<Record<string, unknown>>(
        `SELECT * FROM products
         WHERE ${conditions.join(' AND ')}
         ORDER BY name ASC, id ASC`,
        params,
      );
      return result.rows.map(mapProduct);
    });
  }

  async getProduct(orgId: string, productId: string): Promise<ProductTopology | null> {
    return withOrgTransaction(this.pool, orgId, async (client) => {
      const productResult = await client.query<Record<string, unknown>>(
        'SELECT * FROM products WHERE org_id = $1 AND id = $2',
        [orgId, productId],
      );
      const productRow = productResult.rows[0];
      if (!productRow) return null;

      const membersResult = await client.query<Record<string, unknown>>(
        `SELECT * FROM product_projects
         WHERE org_id = $1 AND product_id = $2
         ORDER BY project_id ASC`,
        [orgId, productId],
      );
      const edgesResult = await client.query<Record<string, unknown>>(
        `SELECT * FROM product_repo_edges
         WHERE org_id = $1 AND product_id = $2
         ORDER BY upstream_project_id ASC, downstream_project_id ASC`,
        [orgId, productId],
      );

      return buildTopology(
        mapProduct(productRow),
        membersResult.rows.map(mapMember),
        edgesResult.rows.map(mapEdge),
      );
    });
  }

  async createProduct(input: CreateProductInput): Promise<Product> {
    const parsed = CreateProductInputSchema.parse(input);
    return withOrgTransaction(this.pool, parsed.orgId, async (client) => {
      const result = await client.query<Record<string, unknown>>(
        `INSERT INTO products (
           org_id,
           id,
           slug,
           name,
           business_line,
           version_policy,
           settings
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING *`,
        [
          parsed.orgId,
          parsed.id ?? crypto.randomUUID(),
          parsed.slug,
          parsed.name,
          parsed.businessLine ?? '',
          serializeJsonb(parsed.versionPolicy ?? {}),
          serializeJsonb(parsed.settings ?? {}),
        ],
      );
      return requireProductRow(result.rows[0]);
    });
  }

  async updateProduct(input: UpdateProductInput): Promise<Product | null> {
    const parsed = UpdateProductInputSchema.parse(input);
    return withOrgTransaction(this.pool, parsed.orgId, async (client) => {
      const assignments = ['updated_at = now()'];
      const params: unknown[] = [parsed.orgId, parsed.productId];
      const addAssignment = (column: string, value: unknown): void => {
        params.push(value);
        assignments.push(`${column} = $${params.length}`);
      };

      if (parsed.slug !== undefined) addAssignment('slug', parsed.slug);
      if (parsed.name !== undefined) addAssignment('name', parsed.name);
      if (parsed.businessLine !== undefined) {
        addAssignment('business_line', parsed.businessLine);
      }
      if (parsed.versionPolicy !== undefined) {
        addAssignment('version_policy', serializeJsonb(parsed.versionPolicy));
      }
      if (parsed.settings !== undefined) {
        addAssignment('settings', serializeJsonb(parsed.settings));
      }
      if (parsed.archived !== undefined) addAssignment('archived', parsed.archived);

      const result = await client.query<Record<string, unknown>>(
        `UPDATE products
         SET ${assignments.join(', ')}
         WHERE org_id = $1 AND id = $2
         RETURNING *`,
        params,
      );
      const row = result.rows[0];
      return row ? mapProduct(row) : null;
    });
  }

  async upsertMember(input: UpsertProductMemberInput): Promise<ProductMember> {
    const parsed = UpsertProductMemberInputSchema.parse(input);
    return withOrgTransaction(this.pool, parsed.orgId, async (client) => {
      const result = await client.query<Record<string, unknown>>(
        `INSERT INTO product_projects (
           org_id,
           product_id,
           project_id,
           repo_role,
           contract_paths,
           default_workflow_slug
         )
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (org_id, product_id, project_id)
         DO UPDATE SET
           repo_role = EXCLUDED.repo_role,
           contract_paths = EXCLUDED.contract_paths,
           default_workflow_slug = EXCLUDED.default_workflow_slug
         RETURNING *`,
        [
          parsed.orgId,
          parsed.productId,
          parsed.projectId,
          parsed.repoRole,
          serializeJsonb(parsed.contractPaths ?? []),
          parsed.defaultWorkflowSlug ?? null,
        ],
      );
      const row = result.rows[0];
      if (!row) throw new Error('Product member was not updated');
      return mapMember(row);
    });
  }

  async removeMember(orgId: string, productId: string, projectId: string): Promise<boolean> {
    return withOrgTransaction(this.pool, orgId, async (client) => {
      const result = await client.query(
        `DELETE FROM product_projects
         WHERE org_id = $1 AND product_id = $2 AND project_id = $3
         RETURNING project_id`,
        [orgId, productId, projectId],
      );
      return (result.rowCount ?? 0) > 0;
    });
  }

  async replaceEdges(input: ReplaceProductEdgesInput): Promise<ProductRepoEdge[]>;
  async replaceEdges(
    orgId: string,
    productId: string,
    edges: readonly ProductRepoEdgeInput[],
  ): Promise<ProductRepoEdge[]>;
  async replaceEdges(
    inputOrOrgId: ReplaceProductEdgesInput | string,
    productIdArgument?: string,
    edgesArgument: readonly ProductRepoEdgeInput[] = [],
  ): Promise<ProductRepoEdge[]> {
    const input: ReplaceProductEdgesInput =
      typeof inputOrOrgId === 'string'
        ? {
            orgId: inputOrOrgId,
            productId: productIdArgument ?? '',
            edges: edgesArgument,
          }
        : inputOrOrgId;

    return withOrgTransaction(this.pool, input.orgId, async (client) => {
      const productResult = await client.query<{ id: string }>(
        'SELECT id FROM products WHERE org_id = $1 AND id = $2 FOR UPDATE',
        [input.orgId, input.productId],
      );
      if (!productResult.rows[0]) {
        throw new Error(`Product not found: ${input.productId}`);
      }

      const memberResult = await client.query<{ project_id: string }>(
        `SELECT project_id FROM product_projects
         WHERE org_id = $1 AND product_id = $2
         ORDER BY project_id ASC`,
        [input.orgId, input.productId],
      );
      const edges = validateEdgeReplacement(
        memberResult.rows.map((row) => row.project_id),
        input.edges,
      );

      await client.query(
        'DELETE FROM product_repo_edges WHERE org_id = $1 AND product_id = $2',
        [input.orgId, input.productId],
      );

      for (const edge of edges) {
        await client.query(
          `INSERT INTO product_repo_edges (
             org_id,
             product_id,
             upstream_project_id,
             downstream_project_id,
             contract_kind
           )
           VALUES ($1, $2, $3, $4, $5)
           RETURNING *`,
          [
            input.orgId,
            input.productId,
            edge.upstreamProjectId,
            edge.downstreamProjectId,
            edge.contractKind,
          ],
        );
      }

      const result = await client.query<Record<string, unknown>>(
        `SELECT * FROM product_repo_edges
         WHERE org_id = $1 AND product_id = $2
         ORDER BY upstream_project_id ASC, downstream_project_id ASC`,
        [input.orgId, input.productId],
      );
      return result.rows.map(mapEdge);
    });
  }
}

export class InMemoryProductRepository implements ProductRepository {
  private readonly products = new Map<string, Product>();
  private readonly members = new Map<string, ProductMember>();
  private readonly edges = new Map<string, ProductRepoEdge>();

  async listProducts(orgId: string, options: ListProductsOptions = {}): Promise<Product[]> {
    const search = (options.q ?? options.query ?? '').toLowerCase();
    return [...this.products.values()]
      .filter((product) => product.orgId === orgId)
      .filter((product) => options.includeArchived || !product.archived)
      .filter(
        (product) =>
          options.businessLine === undefined ||
          product.businessLine === options.businessLine,
      )
      .filter(
        (product) =>
          !search ||
          product.name.toLowerCase().includes(search) ||
          product.slug.toLowerCase().includes(search),
      )
      .sort((left, right) => compareIds(left.name, right.name) || compareIds(left.id, right.id))
      .map((product) => ({ ...product }));
  }

  async getProduct(orgId: string, productId: string): Promise<ProductTopology | null> {
    const product = this.products.get(`${orgId}:${productId}`);
    if (!product) return null;

    const members = [...this.members.values()].filter(
      (member) => member.orgId === orgId && member.productId === productId,
    );
    const edges = [...this.edges.values()].filter(
      (edge) => edge.orgId === orgId && edge.productId === productId,
    );
    return buildTopology({ ...product }, members, edges);
  }

  async createProduct(input: CreateProductInput): Promise<Product> {
    const parsed = CreateProductInputSchema.parse(input);
    const id = parsed.id ?? crypto.randomUUID();
    const productKey = `${parsed.orgId}:${id}`;
    const duplicateSlug = [...this.products.values()].some(
      (product) => product.orgId === parsed.orgId && product.slug === parsed.slug,
    );
    if (this.products.has(productKey) || duplicateSlug) {
      throw createConflictError();
    }

    const now = new Date().toISOString();
    const product: Product = {
      orgId: parsed.orgId,
      id,
      slug: parsed.slug,
      name: parsed.name,
      businessLine: parsed.businessLine ?? '',
      versionPolicy: parsed.versionPolicy ?? {},
      settings: parsed.settings ?? {},
      archived: false,
      createdAt: now,
      updatedAt: now,
    };
    this.products.set(productKey, product);
    return { ...product };
  }

  async updateProduct(input: UpdateProductInput): Promise<Product | null> {
    const parsed = UpdateProductInputSchema.parse(input);
    const productKey = `${parsed.orgId}:${parsed.productId}`;
    const current = this.products.get(productKey);
    if (!current) return null;

    const duplicateSlug =
      parsed.slug !== undefined &&
      [...this.products.values()].some(
        (product) =>
          product.orgId === parsed.orgId &&
          product.id !== parsed.productId &&
          product.slug === parsed.slug,
      );
    if (duplicateSlug) throw createConflictError();

    const updated: Product = {
      ...current,
      slug: parsed.slug ?? current.slug,
      name: parsed.name ?? current.name,
      businessLine: parsed.businessLine ?? current.businessLine,
      versionPolicy: parsed.versionPolicy ?? current.versionPolicy,
      settings: parsed.settings ?? current.settings,
      archived: parsed.archived ?? current.archived,
      updatedAt: new Date().toISOString(),
    };
    this.products.set(productKey, updated);
    return { ...updated };
  }

  async upsertMember(input: UpsertProductMemberInput): Promise<ProductMember> {
    const parsed = UpsertProductMemberInputSchema.parse(input);
    if (!this.products.has(`${parsed.orgId}:${parsed.productId}`)) {
      throw new Error(`Product not found: ${parsed.productId}`);
    }

    const memberKey = `${parsed.orgId}:${parsed.productId}:${parsed.projectId}`;
    const current = this.members.get(memberKey);
    const member: ProductMember = {
      orgId: parsed.orgId,
      productId: parsed.productId,
      projectId: parsed.projectId,
      repoRole: parsed.repoRole,
      contractPaths: parsed.contractPaths ?? current?.contractPaths ?? [],
      defaultWorkflowSlug:
        parsed.defaultWorkflowSlug === undefined
          ? current?.defaultWorkflowSlug ?? null
          : parsed.defaultWorkflowSlug,
      createdAt: current?.createdAt ?? new Date().toISOString(),
    };
    this.members.set(memberKey, member);
    return { ...member };
  }

  async removeMember(orgId: string, productId: string, projectId: string): Promise<boolean> {
    const memberKey = `${orgId}:${productId}:${projectId}`;
    const removed = this.members.delete(memberKey);
    for (const [edgeKey, edge] of this.edges) {
      if (
        edge.orgId === orgId &&
        edge.productId === productId &&
        (edge.upstreamProjectId === projectId || edge.downstreamProjectId === projectId)
      ) {
        this.edges.delete(edgeKey);
      }
    }
    return removed;
  }

  async replaceEdges(input: ReplaceProductEdgesInput): Promise<ProductRepoEdge[]>;
  async replaceEdges(
    orgId: string,
    productId: string,
    edges: readonly ProductRepoEdgeInput[],
  ): Promise<ProductRepoEdge[]>;
  async replaceEdges(
    inputOrOrgId: ReplaceProductEdgesInput | string,
    productIdArgument?: string,
    edgesArgument: readonly ProductRepoEdgeInput[] = [],
  ): Promise<ProductRepoEdge[]> {
    const input: ReplaceProductEdgesInput =
      typeof inputOrOrgId === 'string'
        ? {
            orgId: inputOrOrgId,
            productId: productIdArgument ?? '',
            edges: edgesArgument,
          }
        : inputOrOrgId;

    if (!this.products.has(`${input.orgId}:${input.productId}`)) {
      throw new Error(`Product not found: ${input.productId}`);
    }
    const memberProjectIds = [...this.members.values()]
      .filter(
        (member) => member.orgId === input.orgId && member.productId === input.productId,
      )
      .map((member) => member.projectId);
    const edges = validateEdgeReplacement(memberProjectIds, input.edges);

    for (const [edgeKey, edge] of this.edges) {
      if (edge.orgId === input.orgId && edge.productId === input.productId) {
        this.edges.delete(edgeKey);
      }
    }

    const createdEdges = edges.map((edge) => {
      const created: ProductRepoEdge = {
        orgId: input.orgId,
        productId: input.productId,
        upstreamProjectId: edge.upstreamProjectId,
        downstreamProjectId: edge.downstreamProjectId,
        contractKind: edge.contractKind,
        createdAt: new Date().toISOString(),
      };
      const edgeKey = `${created.orgId}:${created.productId}:${created.upstreamProjectId}:${created.downstreamProjectId}`;
      this.edges.set(edgeKey, created);
      return { ...created };
    });
    return createdEdges;
  }
}

export function createProductRepository(pool?: Pool): ProductRepository {
  return pool ? new PgProductRepository(pool) : new InMemoryProductRepository();
}
