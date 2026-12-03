import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  CreateProductInputSchema,
  ProductRepoEdgeInputSchema,
  UpdateProductInputSchema,
  UpsertProductMemberInputSchema,
  type Product,
  type ProductRepoEdgeInput,
  type ProductTopology,
} from '@aidevos-open/contracts';
import type { ProductRepository } from '@aidevos-open/db';
import { validateProductTopologyDag } from '@aidevos-open/orchestration';

export type ProductAccessRole = 'viewer' | 'maintainer' | 'owner';
export type ProductAccessResolution = ProductAccessRole | null;

export interface ProductRouteDeps {
  productRepository: ProductRepository;
  resolveOrgId: (request: FastifyRequest) => string;
  resolveRole: (request: FastifyRequest) => ProductAccessResolution;
}

interface ProductListQuery {
  includeArchived?: string;
  businessLine?: string;
  q?: string;
}

interface ProductListItem extends Product {
  memberCount: number;
}

const ROLE_RANK: Record<ProductAccessRole, number> = {
  viewer: 0,
  maintainer: 1,
  owner: 2,
};

class ProductRouteError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ProductRouteError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function unwrapBody(value: unknown): unknown {
  if (isRecord(value) && '__parsed' in value) {
    return value.__parsed;
  }
  return value;
}

function bodyRecord(value: unknown): Record<string, unknown> {
  const body = unwrapBody(value);
  if (!isRecord(body)) {
    throw new ProductRouteError(400, 'PRODUCT_INVALID_BODY', 'Request body must be a JSON object');
  }
  return body;
}

function parseIncludeArchived(value: unknown): boolean {
  if (value === undefined || value === null || value === '') return false;
  if (value === true || value === 'true') return true;
  if (value === false || value === 'false') return false;
  throw new ProductRouteError(
    400,
    'PRODUCT_INVALID_QUERY',
    'includeArchived must be true or false',
  );
}

function queryString(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string') {
    throw new ProductRouteError(400, 'PRODUCT_INVALID_QUERY', `${field} must be a string`);
  }
  return value;
}

function parseEdgeBody(value: unknown): ProductRepoEdgeInput[] {
  const body = unwrapBody(value);
  const candidate = Array.isArray(body)
    ? body
    : isRecord(body) && Array.isArray(body.edges)
      ? body.edges
      : undefined;
  if (!candidate) {
    throw new ProductRouteError(
      400,
      'PRODUCT_INVALID_BODY',
      'Request body must contain an edges array',
    );
  }
  return candidate.map((edge) => ProductRepoEdgeInputSchema.parse(edge));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Product request failed';
}

function sendError(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof ProductRouteError) {
    return reply.code(error.status).send({ error: error.code, message: error.message });
  }
  if (error instanceof Error && error.name === 'ZodError') {
    return reply.code(400).send({
      error: 'PRODUCT_INVALID_INPUT',
      message: error.message,
    });
  }
  const code =
    error !== null && typeof error === 'object' && 'code' in error
      ? String((error as { code: unknown }).code)
      : '';
  const message = errorMessage(error);
  if (code === '23505' || message.toLowerCase().includes('already exists')) {
    return reply.code(409).send({
      error: 'PRODUCT_SLUG_CONFLICT',
      message: 'Product slug already exists in organization',
    });
  }
  if (message.toLowerCase().includes('product not found')) {
    return reply.code(404).send({ error: 'PRODUCT_NOT_FOUND', message: 'Product not found' });
  }
  return reply.code(500).send({ error: 'PRODUCT_REQUEST_FAILED', message });
}

function ensureRole(
  request: FastifyRequest,
  reply: FastifyReply,
  deps: ProductRouteDeps,
  required: ProductAccessRole,
): boolean {
  const role = deps.resolveRole(request);
  if (role !== null && ROLE_RANK[role] >= ROLE_RANK[required]) return true;
  reply.code(403).send({
    error: 'PRODUCT_ROLE_REQUIRED',
    message: `${required} role required`,
  });
  return false;
}

function sendTopologyValidationFailure(
  reply: FastifyReply,
  result: Extract<ReturnType<typeof validateProductTopologyDag>, { ok: false }>,
): FastifyReply {
  return reply.code(400).send({
    error: result.code,
    message: result.message,
    ...(result.cycleNodes ? { cycleNodes: result.cycleNodes } : {}),
  });
}

export function registerProductRoutes(app: FastifyInstance, deps: ProductRouteDeps): void {
  app.get<{ Querystring: ProductListQuery }>(
    '/api/v1/products',
    async (request, reply) => {
      if (!ensureRole(request, reply, deps, 'viewer')) return reply;
      try {
        const orgId = deps.resolveOrgId(request);
        const includeArchived = parseIncludeArchived(request.query.includeArchived);
        const businessLine = queryString(request.query.businessLine, 'businessLine');
        const search = queryString(request.query.q, 'q');
        const products = await deps.productRepository.listProducts(orgId, {
          includeArchived,
          businessLine,
          q: search,
        });
        const items = await Promise.all(
          products.map(async (product): Promise<ProductListItem> => {
            const topology = await deps.productRepository.getProduct(orgId, product.id);
            return {
              ...product,
              memberCount: topology?.members.length ?? 0,
            };
          }),
        );
        return reply.send({ products: items });
      } catch (error) {
        return sendError(reply, error);
      }
    },
  );

  app.post('/api/v1/products', async (request, reply) => {
    if (!ensureRole(request, reply, deps, 'maintainer')) return reply;
    try {
      const body = bodyRecord(request.body);
      const parsed = CreateProductInputSchema.omit({ orgId: true }).parse(body);
      const product = await deps.productRepository.createProduct({
        ...parsed,
        orgId: deps.resolveOrgId(request),
      });
      return reply.code(201).send(product);
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.get<{ Params: { productId: string } }>(
    '/api/v1/products/:productId',
    async (request, reply) => {
      if (!ensureRole(request, reply, deps, 'viewer')) return reply;
      try {
        const topology = await deps.productRepository.getProduct(
          deps.resolveOrgId(request),
          request.params.productId,
        );
        if (!topology) {
          return reply.code(404).send({
            error: 'PRODUCT_NOT_FOUND',
            message: 'Product not found',
          });
        }
        return reply.send(topology);
      } catch (error) {
        return sendError(reply, error);
      }
    },
  );

  app.patch<{ Params: { productId: string } }>(
    '/api/v1/products/:productId',
    async (request, reply) => {
      if (!ensureRole(request, reply, deps, 'maintainer')) return reply;
      try {
        const body = bodyRecord(request.body);
        const parsed = UpdateProductInputSchema.omit({
          orgId: true,
          productId: true,
        }).parse(body);
        const product = await deps.productRepository.updateProduct({
          ...parsed,
          orgId: deps.resolveOrgId(request),
          productId: request.params.productId,
        });
        if (!product) {
          return reply.code(404).send({
            error: 'PRODUCT_NOT_FOUND',
            message: 'Product not found',
          });
        }
        return reply.send(product);
      } catch (error) {
        return sendError(reply, error);
      }
    },
  );

  app.put<{ Params: { productId: string; projectId: string } }>(
    '/api/v1/products/:productId/projects/:projectId',
    async (request, reply) => {
      if (!ensureRole(request, reply, deps, 'maintainer')) return reply;
      try {
        const orgId = deps.resolveOrgId(request);
        const existing = await deps.productRepository.getProduct(orgId, request.params.productId);
        if (!existing) {
          return reply.code(404).send({
            error: 'PRODUCT_NOT_FOUND',
            message: 'Product not found',
          });
        }
        const body = bodyRecord(request.body);
        const parsed = UpsertProductMemberInputSchema.omit({
          orgId: true,
          productId: true,
          projectId: true,
        }).parse(body);
        const member = await deps.productRepository.upsertMember({
          ...parsed,
          orgId,
          productId: request.params.productId,
          projectId: request.params.projectId,
        });
        return reply.send(member);
      } catch (error) {
        return sendError(reply, error);
      }
    },
  );

  app.delete<{ Params: { productId: string; projectId: string } }>(
    '/api/v1/products/:productId/projects/:projectId',
    async (request, reply) => {
      if (!ensureRole(request, reply, deps, 'maintainer')) return reply;
      try {
        const orgId = deps.resolveOrgId(request);
        const existing = await deps.productRepository.getProduct(orgId, request.params.productId);
        if (!existing) {
          return reply.code(404).send({
            error: 'PRODUCT_NOT_FOUND',
            message: 'Product not found',
          });
        }
        const removed = await deps.productRepository.removeMember(
          orgId,
          request.params.productId,
          request.params.projectId,
        );
        if (!removed) {
          return reply.code(404).send({
            error: 'PRODUCT_MEMBER_NOT_FOUND',
            message: 'Product member not found',
          });
        }
        return reply.code(204).send();
      } catch (error) {
        return sendError(reply, error);
      }
    },
  );

  app.put<{ Params: { productId: string } }>(
    '/api/v1/products/:productId/edges',
    async (request, reply) => {
      if (!ensureRole(request, reply, deps, 'maintainer')) return reply;
      try {
        const orgId = deps.resolveOrgId(request);
        const existing = await deps.productRepository.getProduct(orgId, request.params.productId);
        if (!existing) {
          return reply.code(404).send({
            error: 'PRODUCT_NOT_FOUND',
            message: 'Product not found',
          });
        }
        const edges = parseEdgeBody(request.body);
        const validation = validateProductTopologyDag(
          existing.members.map((member) => member.projectId),
          edges.map((edge) => ({
            upstreamProjectId: edge.upstreamProjectId,
            downstreamProjectId: edge.downstreamProjectId,
          })),
        );
        if (!validation.ok) {
          return sendTopologyValidationFailure(reply, validation);
        }
        const savedEdges = await deps.productRepository.replaceEdges({
          orgId,
          productId: request.params.productId,
          edges,
        });
        return reply.send(savedEdges);
      } catch (error) {
        return sendError(reply, error);
      }
    },
  );
}
