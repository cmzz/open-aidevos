import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type {
  DeliveryPlanRepository,
  DeliveryPlanUnlockMode,
  ProductRepository,
  RequirementRepository,
} from '@aidevos-open/db';
import { validateProductTopologyDag } from '@aidevos-open/orchestration';

export type DeliveryPlanAccessRole = 'viewer' | 'reviewer' | 'maintainer' | 'owner';

export interface DeliveryPlanRouteDeps {
  deliveryPlanRepository: DeliveryPlanRepository;
  productRepository: ProductRepository;
  requirementRepository: RequirementRepository;
  resolveOrgId: (request: FastifyRequest) => string;
  resolveRole: (request: FastifyRequest) => DeliveryPlanAccessRole | null;
  resolveUserId: (request: FastifyRequest) => string | null;
}

const ROLE_RANK: Record<DeliveryPlanAccessRole, number> = {
  viewer: 0,
  reviewer: 1,
  maintainer: 2,
  owner: 3,
};

const FALLBACK_USER_ID = '00000000-0000-0000-0000-000000000001';

function requireRole(
  request: FastifyRequest,
  deps: DeliveryPlanRouteDeps,
  minimum: DeliveryPlanAccessRole,
  reply: FastifyReply,
): boolean {
  const role = deps.resolveRole(request);
  if (!role) {
    reply.code(401).send({ code: 'UNAUTHORIZED', error: 'Authentication is required' });
    return false;
  }
  if (ROLE_RANK[role] < ROLE_RANK[minimum]) {
    reply.code(403).send({ code: 'FORBIDDEN', error: `Role ${minimum} or higher is required` });
    return false;
  }
  return true;
}

export function registerDeliveryPlanRoutes(
  app: FastifyInstance,
  deps: DeliveryPlanRouteDeps,
): void {
  app.get('/api/v1/delivery-plans', async (request, reply) => {
    if (!requireRole(request, deps, 'viewer', reply)) return;
    const orgId = deps.resolveOrgId(request);
    const query = (request.query ?? {}) as Record<string, string | undefined>;
    const plans = await deps.deliveryPlanRepository.listPlans(orgId, {
      productId: query.productId || undefined,
      requirementId: query.requirementId || undefined,
    });
    return reply.send({ plans });
  });

  app.get<{ Params: { planId: string } }>('/api/v1/delivery-plans/:planId', async (request, reply) => {
    if (!requireRole(request, deps, 'viewer', reply)) return;
    const orgId = deps.resolveOrgId(request);
    const plan = await deps.deliveryPlanRepository.getPlan(orgId, request.params.planId);
    if (!plan) {
      return reply.code(404).send({ code: 'DELIVERY_PLAN_NOT_FOUND', error: 'Delivery plan not found' });
    }
    return reply.send(plan);
  });

  app.post('/api/v1/delivery-plans', async (request, reply) => {
    if (!requireRole(request, deps, 'maintainer', reply)) return;
    const orgId = deps.resolveOrgId(request);
    const rawBody = request.body as Record<string, unknown> | undefined;
    const body = (
      rawBody && typeof rawBody === 'object' && '__parsed' in rawBody
        ? rawBody.__parsed
        : rawBody ?? {}
    ) as Record<string, unknown>;
    const productId = String(body.productId ?? '').trim();
    const requirementId = String(body.requirementId ?? '').trim();
    const snapshotId = String(body.snapshotId ?? '').trim();
    const unlockMode: DeliveryPlanUnlockMode =
      body.unlockMode === 'on_pr_attested' ? 'on_pr_attested' : 'on_pr_merged';

    if (!productId || !requirementId || !snapshotId) {
      return reply.code(400).send({
        code: 'MISSING_FIELDS',
        error: 'productId, requirementId, and snapshotId are required',
      });
    }

    const topology = await deps.productRepository.getProduct(orgId, productId);
    if (!topology) {
      return reply.code(404).send({ code: 'PRODUCT_NOT_FOUND', error: 'Product not found' });
    }
    const requirement = await deps.requirementRepository.getRequirement(orgId, requirementId);
    if (!requirement || requirement.productId !== productId) {
      return reply.code(404).send({ code: 'REQUIREMENT_NOT_FOUND', error: 'Requirement not found' });
    }
    const snapshot = await deps.requirementRepository.getSnapshot(orgId, snapshotId);
    if (!snapshot || snapshot.requirementId !== requirement.id) {
      return reply.code(404).send({ code: 'SNAPSHOT_NOT_FOUND', error: 'Snapshot not found' });
    }

    const requestedProjectIds = Array.isArray(body.projectIds)
      ? body.projectIds.map(String)
      : topology.members.map((m) => m.projectId);
    const selectedSet = new Set(requestedProjectIds);
    const selectedMembers = topology.members.filter((m) => selectedSet.has(m.projectId));
    if (selectedMembers.length === 0) {
      return reply.code(400).send({
        code: 'NO_TARGET_REPOS',
        error: 'Delivery plan must target at least one repository attached to the product',
      });
    }

    const filteredEdges = topology.edges.filter(
      (e) => selectedSet.has(e.upstreamProjectId) && selectedSet.has(e.downstreamProjectId),
    );
    const dag = validateProductTopologyDag(
      selectedMembers.map((m) => m.projectId),
      filteredEdges,
    );
    if (!dag.ok) {
      return reply.code(400).send({ code: dag.code, error: dag.message });
    }

    const waveByProject = new Map<string, number>();
    dag.waves.forEach((wave, idx) => {
      for (const pid of wave) waveByProject.set(pid, idx + 1);
    });

    const created = await deps.deliveryPlanRepository.createPlan({
      orgId,
      productId,
      requirementId,
      snapshotId: snapshot.id,
      snapshotSha: snapshot.snapshotSha,
      unlockMode,
      initiatedByUserId: deps.resolveUserId(request) ?? FALLBACK_USER_ID,
      items: selectedMembers.map((member) => ({
        projectId: member.projectId,
        repoRole: member.repoRole,
        waveIndex: waveByProject.get(member.projectId) ?? 1,
        dependsOnProjectIds: filteredEdges
          .filter((e) => e.downstreamProjectId === member.projectId)
          .map((e) => e.upstreamProjectId),
      })),
    });

    return reply.code(201).send(created);
  });
}
