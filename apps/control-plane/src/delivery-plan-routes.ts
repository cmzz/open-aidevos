import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type {
  DeliveryPlanRepository,
  DeliveryPlanUnlockMode,
  ProductRepository,
  RequirementRepository,
} from '@aidevos-open/db';
import { validateProductTopologyDag } from '@aidevos-open/orchestration';
import type { DeliveryPlanOrchestrator } from './delivery-plan-orchestrator.js';

export type DeliveryPlanAccessRole = 'viewer' | 'reviewer' | 'maintainer' | 'owner';

export interface DeliveryPlanRouteDeps {
  deliveryPlanRepository: DeliveryPlanRepository;
  productRepository: ProductRepository;
  requirementRepository: RequirementRepository;
  orchestrator?: DeliveryPlanOrchestrator;
  resolveOrgId: (request: FastifyRequest) => string;
  resolveRole: (request: FastifyRequest) => DeliveryPlanAccessRole | null;
  resolveUserId: (request: FastifyRequest) => string | null;
  resolveActor?: (request: FastifyRequest) => string;
}

const ROLE_RANK: Record<DeliveryPlanAccessRole, number> = {
  viewer: 0,
  reviewer: 1,
  maintainer: 2,
  owner: 3,
};

function actorForRequest(request: FastifyRequest, deps: DeliveryPlanRouteDeps): string {
  return deps.resolveActor?.(request) ?? deps.resolveUserId(request) ?? request.id;
}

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

    const actorUserId = deps.resolveUserId(request);
    const actor = actorForRequest(request, deps);
    const created = await deps.deliveryPlanRepository.createPlan({
      orgId,
      productId,
      requirementId,
      snapshotId: snapshot.id,
      snapshotSha: snapshot.snapshotSha,
      unlockMode,
      initiatedByUserId: actorUserId,
      initiatedBySubject: actor,
      items: selectedMembers.map((member) => ({
        projectId: member.projectId,
        repoRole: member.repoRole,
        waveIndex: waveByProject.get(member.projectId) ?? 1,
        dependsOnProjectIds: filteredEdges
          .filter((e) => e.downstreamProjectId === member.projectId)
          .map((e) => e.upstreamProjectId),
      })),
    });
    const dispatched = deps.orchestrator
      ? await deps.orchestrator.dispatchReadyWaveItems(orgId, created.plan.id, actor, {
          requirementSlug: requirement.slug,
          requirementVersionLabel: snapshot.versionLabel,
        })
      : null;

    return reply.code(201).send({
      plan: dispatched?.plan ?? created.plan,
      items: dispatched?.items ?? created.items,
      dispatchedItemIds: dispatched?.dispatchedItemIds ?? [],
      errors: dispatched?.errors ?? [],
    });
  });

  app.post<{ Params: { planId: string } }>(
    '/api/v1/delivery-plans/:planId/advance',
    async (request, reply) => {
      if (!requireRole(request, deps, 'maintainer', reply)) return;
      if (!deps.orchestrator) {
        return reply.code(503).send({
          code: 'DELIVERY_PLAN_ORCHESTRATOR_UNAVAILABLE',
          error: 'Delivery plan orchestration is unavailable',
        });
      }
      const orgId = deps.resolveOrgId(request);
      const actor = actorForRequest(request, deps);
      const advanced = await deps.orchestrator.advancePlan(
        orgId,
        request.params.planId,
        actor,
      );
      if (!advanced) {
        return reply.code(404).send({
          code: 'DELIVERY_PLAN_NOT_FOUND',
          error: 'Delivery plan not found',
        });
      }
      return reply.send(advanced);
    },
  );

  // Linear-for-Agents: 1-click Defect -> Targeted Bugfix Delivery Plan
  app.post<{ Params: { slug: string; defectId: string } }>(
    '/api/v1/requirements/:slug/defects/:defectId/dispatch-bugfix',
    async (request, reply) => {
      if (!requireRole(request, deps, 'maintainer', reply)) return;
      const orgId = deps.resolveOrgId(request);
      const rawBody = request.body as Record<string, unknown> | undefined;
      const body = (
        rawBody && typeof rawBody === 'object' && '__parsed' in rawBody
          ? rawBody.__parsed
          : rawBody ?? {}
      ) as Record<string, unknown>;

      const allReqs = await deps.requirementRepository.listRequirements(orgId, {});
      const requirement = allReqs.find((r) => r.slug === request.params.slug) ?? null;
      if (!requirement) {
        return reply.code(404).send({ code: 'REQUIREMENT_NOT_FOUND', error: 'Requirement not found' });
      }
      const defect = await deps.requirementRepository.getDefect(orgId, request.params.defectId);
      if (!defect || defect.requirementId !== requirement.id) {
        return reply.code(404).send({ code: 'DEFECT_NOT_FOUND', error: 'Defect not found' });
      }
      if (!requirement.latestSnapshotId) {
        return reply.code(409).send({ code: 'NO_SNAPSHOT', error: 'Requirement has no snapshot to dispatch from' });
      }
      const snapshot = await deps.requirementRepository.getSnapshot(orgId, requirement.latestSnapshotId);
      if (!snapshot) {
        return reply.code(404).send({ code: 'SNAPSHOT_NOT_FOUND', error: 'Latest snapshot not found' });
      }
      const topology = await deps.productRepository.getProduct(orgId, requirement.productId);
      if (!topology || topology.members.length === 0) {
        return reply.code(400).send({
          code: 'NO_TARGET_REPOS',
          error: 'Product has no attached repositories for bugfix dispatch',
        });
      }

      const requestedProjectId = typeof body.projectId === 'string' ? body.projectId.trim() : '';
      const targetMember =
        topology.members.find((m) => m.projectId === requestedProjectId) ?? topology.members[0]!;
      const actorUserId = deps.resolveUserId(request);
      const actor = actorForRequest(request, deps);

      const created = await deps.deliveryPlanRepository.createPlan({
        orgId,
        productId: requirement.productId,
        requirementId: requirement.id,
        snapshotId: snapshot.id,
        snapshotSha: snapshot.snapshotSha,
        unlockMode: 'on_pr_merged',
        initiatedByUserId: actorUserId,
        initiatedBySubject: actor,
        items: [
          {
            projectId: targetMember.projectId,
            repoRole: targetMember.repoRole,
            waveIndex: 1,
            dependsOnProjectIds: [],
          },
        ],
      });

      const dispatched = deps.orchestrator
        ? await deps.orchestrator.dispatchReadyWaveItems(
            orgId,
            created.plan.id,
            actor,
            {
              requirementSlug: requirement.slug,
              requirementVersionLabel: snapshot.versionLabel,
              defectId: defect.id,
              defectTitle: defect.title,
              defectDescription: defect.description,
            },
          )
        : null;
      const linkedIssueIntakeId =
        dispatched?.items.find((item) => item.issueIntakeId)?.issueIntakeId ?? null;
      const updatedDefect =
        defect.status === 'open'
          ? await deps.requirementRepository.updateDefect({
              orgId,
              defectId: defect.id,
              status: 'in_progress',
              ...(linkedIssueIntakeId ? { linkedIssueIntakeId } : {}),
            })
          : linkedIssueIntakeId
            ? await deps.requirementRepository.updateDefect({
                orgId,
                defectId: defect.id,
                linkedIssueIntakeId,
              })
            : defect;

      if (actorUserId) await deps.requirementRepository.createComment({
        orgId,
        requirementId: requirement.id,
        targetKind: 'defect',
        defectId: defect.id,
        authorUserId: actorUserId,
        body: `已一键派发 Bugfix 交付计划（Plan ${created.plan.id.slice(0, 8)}，目标角色 ${targetMember.repoRole}，基于快照 ${snapshot.versionLabel}）。前往 /plans 查看执行进度。`,
      });

      return reply.code(201).send({
        ok: true,
        plan: dispatched?.plan ?? created.plan,
        items: dispatched?.items ?? created.items,
        dispatchedItemIds: dispatched?.dispatchedItemIds ?? [],
        errors: dispatched?.errors ?? [],
        defect: updatedDefect ?? defect,
        targetMember,
      });
    },
  );

  // Linear Triage Intelligence: org-wide smart triage inbox
  app.get('/api/v1/inbox/triage', async (request, reply) => {
    if (!requireRole(request, deps, 'viewer', reply)) return;
    const orgId = deps.resolveOrgId(request);
    const products = await deps.productRepository.listProducts(orgId);
    const requirements = await deps.requirementRepository.listRequirements(orgId, {});

    const productMap = new Map(products.map((p) => [p.id, p]));
    const topologyCache = new Map<string, Awaited<ReturnType<ProductRepository['getProduct']>>>();
    for (const p of products) {
      topologyCache.set(p.id, await deps.productRepository.getProduct(orgId, p.id));
    }

    const tokenize = (text: string): Set<string> =>
      new Set(
        text
          .toLowerCase()
          .replace(/[^\p{L}\p{N}\s]/gu, ' ')
          .split(/\s+/)
          .filter((t) => t.length >= 2),
      );

    const recommendMember = (
      text: string,
      members: Array<{ projectId: string; repoRole: string }>,
    ): { projectId: string; repoRole: string } | null => {
      if (members.length === 0) return null;
      const lower = text.toLowerCase();
      const wantsFrontend = /ui|css|窄屏|卡片|按钮|原型|前端|页面|iframe|layout/.test(lower);
      const wantsContract = /schema|contract|契约|openapi|接口|协议/.test(lower);
      const wantsBackend = /api|鉴权|sql|db|沙箱|worker|后端|token|rls/.test(lower);
      if (wantsFrontend) {
        const hit = members.find((m) => m.repoRole === 'frontend');
        if (hit) return hit;
      }
      if (wantsContract) {
        const hit = members.find((m) => m.repoRole === 'api-contract' || m.repoRole === 'shared-lib');
        if (hit) return hit;
      }
      if (wantsBackend) {
        const hit = members.find((m) => m.repoRole === 'backend' || m.repoRole === 'monorepo');
        if (hit) return hit;
      }
      return members[0] ?? null;
    };

    interface TriageItem {
      id: string;
      kind: 'defect' | 'requirement_confirmation';
      priority: 'P0' | 'P1' | 'P2' | 'P3';
      title: string;
      subtitle: string;
      productId: string;
      productName: string;
      requirementSlug: string;
      requirementTitle: string;
      defectId?: string;
      snapshotId?: string;
      versionLabel?: string | null;
      recommendedProjectId: string | null;
      recommendedRole: string | null;
      duplicateHint: string | null;
      createdAt: string;
    }

    const items: TriageItem[] = [];

    for (const req of requirements) {
      if (req.status === 'archived') continue;
      const prod = productMap.get(req.productId);
      const topo = topologyCache.get(req.productId);
      const members = topo?.members ?? [];

      // 1. Pending snapshot confirmation
      if (req.latestSnapshotId && req.confirmedSnapshotId !== req.latestSnapshotId) {
        items.push({
          id: `confirm:${req.id}:${req.latestSnapshotId}`,
          kind: 'requirement_confirmation',
          priority: 'P1',
          title: `待签字确认：${req.notes || req.slug} (${req.latestVersionLabel ?? 'draft'})`,
          subtitle: '最新不可变需求快照尚未完成签字确认，确认后即可锁定跨仓交付基线。',
          productId: req.productId,
          productName: prod?.name ?? req.productId.slice(0, 8),
          requirementSlug: req.slug,
          requirementTitle: req.notes || req.slug,
          snapshotId: req.latestSnapshotId,
          versionLabel: req.latestVersionLabel,
          recommendedProjectId: members[0]?.projectId ?? null,
          recommendedRole: members[0]?.repoRole ?? null,
          duplicateHint: null,
          createdAt: req.updatedAt,
        });
      }

      // 2. Open defects with duplicate detection & repo routing suggestion
      const defects = await deps.requirementRepository.listDefects(orgId, req.id);
      const openDefects = defects.filter((d) => d.status === 'open');
      for (const defect of openDefects) {
        const tokens = tokenize(`${defect.title} ${defect.description}`);
        let duplicateHint: string | null = null;
        for (const other of defects) {
          if (other.id === defect.id) continue;
          const otherTokens = tokenize(`${other.title} ${other.description}`);
          if (tokens.size === 0 || otherTokens.size === 0) continue;
          let overlap = 0;
          for (const tk of tokens) {
            if (otherTokens.has(tk)) overlap += 1;
          }
          const union = new Set([...tokens, ...otherTokens]).size;
          if (union > 0 && overlap / union >= 0.45) {
            duplicateHint = `与「${other.title}」高度相似`;
            break;
          }
        }
        const rec = recommendMember(`${defect.title} ${defect.description}`, members);
        items.push({
          id: `defect:${defect.id}`,
          kind: 'defect',
          priority: defect.priority,
          title: defect.title,
          subtitle: defect.description.slice(0, 140) || '等待分诊与派发修复',
          productId: req.productId,
          productName: prod?.name ?? req.productId.slice(0, 8),
          requirementSlug: req.slug,
          requirementTitle: req.notes || req.slug,
          defectId: defect.id,
          recommendedProjectId: rec?.projectId ?? null,
          recommendedRole: rec?.repoRole ?? null,
          duplicateHint,
          createdAt: defect.createdAt,
        });
      }
    }

    const priorityRank: Record<string, number> = { P0: 0, P1: 1, P2: 2, P3: 3 };
    items.sort((a, b) => {
      const pDiff = (priorityRank[a.priority] ?? 9) - (priorityRank[b.priority] ?? 9);
      return pDiff !== 0 ? pDiff : b.createdAt.localeCompare(a.createdAt);
    });

    const openDefects = items.filter((i) => i.kind === 'defect').length;
    const pendingConfirmations = items.filter((i) => i.kind === 'requirement_confirmation').length;
    return reply.send({
      items,
      summary: {
        openDefects,
        pendingConfirmations,
        total: items.length,
      },
    });
  });
}
