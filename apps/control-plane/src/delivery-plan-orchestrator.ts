import crypto from 'node:crypto';
import type {
  DeliveryPlan,
  DeliveryPlanItem,
  DeliveryPlanRepository,
  DeliveryPlanState,
  IssueIntakeRow,
  RequirementRepository,
} from '@aidevos-open/db';
import type { IssueIntakeRepository } from './issue-intake-store.js';

export interface DeliveryPlanDispatchContext {
  requirementSlug?: string;
  requirementVersionLabel?: string | null;
  defectId?: string;
  defectTitle?: string;
  defectDescription?: string;
}

export interface DispatchSpecAuthoringItemInput {
  orgId: string;
  plan: DeliveryPlan;
  item: DeliveryPlanItem;
  issueIntake: IssueIntakeRow;
  actor: string;
  context?: DeliveryPlanDispatchContext;
}

export type DispatchSpecAuthoringItem = (
  input: DispatchSpecAuthoringItemInput,
) => Promise<{ runId?: string } | void>;

export interface DeliveryPlanDispatchError {
  itemId: string;
  message: string;
}

export interface DeliveryPlanDispatchResult {
  plan: DeliveryPlan;
  items: DeliveryPlanItem[];
  dispatchedItemIds: string[];
  errors: DeliveryPlanDispatchError[];
}

export interface DeliveryPlanRunLifecycleEvent {
  orgId: string;
  runId: string;
  kind: 'spec_pr_published' | 'spec_pr_merged' | 'pr_attested' | 'pr_merged' | 'failed';
  specId?: string;
  implRunId?: string;
  headSha?: string;
  reviewUrl?: string | null;
  actor: string;
  issueIntakeId?: string;
}

export interface DeliveryPlanLifecycleResult {
  affectedItemIds: string[];
  plans: DeliveryPlanDispatchResult[];
}

export interface DeliveryPlanOrchestratorDeps {
  deliveryPlanRepository: DeliveryPlanRepository;
  requirementRepository: RequirementRepository;
  issueIntakeRepository: IssueIntakeRepository;
  dispatchSpecAuthoringItem: DispatchSpecAuthoringItem;
}

interface UpstreamPin {
  upstreamItemId: string;
  upstreamProjectId: string;
  repoRole: string;
  headSha: string | null;
  reviewUrl: string | null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function clonePins(
  pins: Array<Record<string, unknown>>,
): Array<Record<string, unknown>> {
  return pins.map((pin) => ({ ...pin }));
}

function mergeUpstreamPins(
  current: Array<Record<string, unknown>>,
  additions: UpstreamPin[],
): Array<Record<string, unknown>> {
  const merged = new Map<string, Record<string, unknown>>();
  for (const pin of clonePins(current)) {
    merged.set(String(pin.upstreamItemId ?? ''), pin);
  }
  for (const addition of additions) {
    const existing = merged.get(addition.upstreamItemId) ?? {};
    merged.set(addition.upstreamItemId, {
      ...existing,
      ...addition,
      headSha: addition.headSha ?? existing.headSha ?? null,
      reviewUrl: addition.reviewUrl ?? existing.reviewUrl ?? null,
    });
  }
  return [...merged.values()];
}

function isDependencySatisfied(
  dependency: DeliveryPlanItem,
  unlockMode: DeliveryPlan['unlockMode'],
): boolean {
  if (unlockMode === 'on_pr_attested') {
    return dependency.state === 'pr_open' || dependency.state === 'merged';
  }
  return dependency.state === 'merged';
}

function calculatePlanState(items: DeliveryPlanItem[]): DeliveryPlanState {
  if (items.some((item) => item.state === 'failed')) return 'partial_failed';
  if (items.length > 0 && items.every((item) => item.state === 'merged')) {
    return 'completed';
  }
  if (
    items.every((item) => item.state === 'pr_open' || item.state === 'merged') &&
    items.some((item) => item.state === 'pr_open')
  ) {
    return 'awaiting_merge';
  }
  return 'running';
}

export class DeliveryPlanOrchestrator {
  constructor(private readonly deps: DeliveryPlanOrchestratorDeps) {}

  async dispatchReadyWaveItems(
    orgId: string,
    planId: string,
    actor: string,
    context?: DeliveryPlanDispatchContext,
  ): Promise<DeliveryPlanDispatchResult | null> {
    const loaded = await this.deps.deliveryPlanRepository.getPlan(orgId, planId);
    if (!loaded) return null;

    const itemById = new Map(loaded.items.map((item) => [item.id, item]));
    const readyItems = loaded.items.filter((item) => {
      if (item.state !== 'spec_authoring' || item.issueIntakeId !== null) return false;
      return item.dependsOnItemIds.every((dependencyId) => {
        const dependency = itemById.get(dependencyId);
        return dependency ? isDependencySatisfied(dependency, loaded.plan.unlockMode) : false;
      });
    });

    const dispatchedItemIds: string[] = [];
    const errors: DeliveryPlanDispatchError[] = [];
    const updatedItems = new Map(loaded.items.map((item) => [item.id, item]));

    for (const item of readyItems) {
      let createdIssueIntakeId: string | null = null;
      try {
        const requirement = await this.deps.requirementRepository.getRequirement(
          orgId,
          loaded.plan.requirementId,
        );
        if (!requirement) {
          throw new Error(`Requirement not found: ${loaded.plan.requirementId}`);
        }
        const snapshot = await this.deps.requirementRepository.getSnapshot(
          orgId,
          loaded.plan.snapshotId,
        );
        if (!snapshot) {
          throw new Error(`Requirement snapshot not found: ${loaded.plan.snapshotId}`);
        }

        const requirementSlug = context?.requirementSlug ?? requirement.slug;
        const versionLabel =
          context?.requirementVersionLabel ?? snapshot.versionLabel;
        const title = context?.defectId
          ? `${context.defectTitle ?? 'Defect bugfix'} [${requirementSlug} ${versionLabel} / ${item.repoRole}]`
          : `${requirementSlug} ${versionLabel} / ${item.repoRole}`;
        const markdown = snapshot as typeof snapshot & {
          prdMarkdown?: string;
          solutionMarkdown?: string;
        };
        const requirementSnapshotBody = [
          markdown.prdMarkdown,
          markdown.solutionMarkdown,
          snapshot.changeSummary,
          context?.defectDescription,
        ].filter((part): part is string => typeof part === 'string' && part.trim().length > 0).join('\n\n');
        const intake = await this.deps.issueIntakeRepository.upsertIntake({
          orgId,
          id: crypto.randomUUID(),
          projectId: item.projectId,
          sourceKind: 'product_requirement',
          externalIssueId: `delivery-plan:${loaded.plan.id}:${item.id}`,
          issueNumber: `${loaded.plan.id.slice(0, 8)}-w${item.waveIndex}-${item.repoRole}`,
          title,
          reservedChangeKey: `delivery-${loaded.plan.id.slice(0, 8)}-${item.id.slice(0, 8)}`,
          profile: context?.defectId ? 'bugfix' : 'feature',
          phase: 'spec_authoring',
          clarificationsLeft: 0,
          autoImplRequested: true,
          deliveryPlanItemId: item.id,
          metadata: {
            productId: loaded.plan.productId,
            requirementId: loaded.plan.requirementId,
            snapshotId: loaded.plan.snapshotId,
            snapshotSha: loaded.plan.snapshotSha,
            planId: loaded.plan.id,
            planItemId: item.id,
            pinnedUpstreamRefs: clonePins(item.pinnedUpstreamRefs),
            requirementSnapshotBody,
            requirementSlug,
            requirementVersionLabel: versionLabel,
            repoRole: item.repoRole,
            ...(context?.defectId ? { defectId: context.defectId } : {}),
          },
        });
        createdIssueIntakeId = intake.id;

        const dispatchResult = await this.deps.dispatchSpecAuthoringItem({
          orgId,
          plan: loaded.plan,
          item,
          issueIntake: intake,
          actor,
          context,
        });
        const updated = await this.deps.deliveryPlanRepository.updatePlanItem({
          orgId,
          itemId: item.id,
          issueIntakeId: intake.id,
          specRunId: dispatchResult?.runId ?? null,
        });
        if (!updated) {
          throw new Error(`Delivery plan item disappeared: ${item.id}`);
        }
        updatedItems.set(updated.id, updated);
        dispatchedItemIds.push(updated.id);
      } catch (error) {
        errors.push({ itemId: item.id, message: errorMessage(error) });
        const failed = await this.deps.deliveryPlanRepository.updatePlanItem({
          orgId,
          itemId: item.id,
          state: 'failed',
          issueIntakeId: createdIssueIntakeId,
        });
        if (failed) updatedItems.set(failed.id, failed);
      }
    }

    const items = [...updatedItems.values()];
    const nextState =
      errors.length > 0 ? 'partial_failed' : calculatePlanState(items);
    const plan =
      (await this.deps.deliveryPlanRepository.updatePlanState(
        orgId,
        loaded.plan.id,
        nextState,
      )) ?? loaded.plan;
    return { plan, items, dispatchedItemIds, errors };
  }

  async handleRunLifecycleEvent(
    event: DeliveryPlanRunLifecycleEvent,
  ): Promise<DeliveryPlanLifecycleResult> {
    let items = await this.deps.deliveryPlanRepository.findItemsByRunId(
      event.orgId,
      event.runId,
    );
    if (items.length === 0 && event.issueIntakeId) {
      items = await this.deps.deliveryPlanRepository.findItemsByIssueIntakeId(
        event.orgId,
        event.issueIntakeId,
      );
    }
    if (items.length === 0) {
      return { affectedItemIds: [], plans: [] };
    }

    const planIds = new Set<string>();
    for (const item of items) {
      const isSpecEvent = event.kind.startsWith('spec_pr_') ||
        (item.specRunId === event.runId && item.implRunId !== event.runId);
      const nextState = event.kind === 'failed'
        ? 'failed'
        : isSpecEvent
          ? event.kind === 'spec_pr_merged' || event.kind === 'pr_merged'
            ? event.implRunId ? 'impl_running' : 'spec_ready'
            : 'spec_pr_open'
          : event.kind === 'pr_merged' ? 'merged' : 'pr_open';
      await this.deps.deliveryPlanRepository.updatePlanItem({
        orgId: event.orgId,
        itemId: item.id,
        state: nextState,
        ...(isSpecEvent && (event.kind === 'spec_pr_merged' || event.kind === 'pr_merged')
          ? {
              ...(event.specId ? { specId: event.specId } : {}),
              ...(event.implRunId ? { implRunId: event.implRunId } : {}),
              ...(event.implRunId && event.implRunId !== item.implRunId
                ? { publishedHeadSha: null, publishedReviewUrl: null }
                : {}),
            }
          : {}),
        ...(!isSpecEvent && event.kind !== 'failed'
          ? {
              ...(event.headSha ? { publishedHeadSha: event.headSha } : {}),
              ...(event.reviewUrl !== undefined ? { publishedReviewUrl: event.reviewUrl } : {}),
            }
          : {}),
      });
      planIds.add(item.planId);
    }

    const plans: DeliveryPlanDispatchResult[] = [];
    for (const planId of planIds) {
      const advanced = await this.advancePlan(event.orgId, planId, event.actor);
      if (advanced) plans.push(advanced);
    }
    return { affectedItemIds: items.map((item) => item.id), plans };
  }

  async advancePlan(
    orgId: string,
    planId: string,
    actor: string,
  ): Promise<DeliveryPlanDispatchResult | null> {
    const loaded = await this.deps.deliveryPlanRepository.getPlan(orgId, planId);
    if (!loaded) return null;

    const itemById = new Map(loaded.items.map((item) => [item.id, item]));
    const updatedItems = new Map(loaded.items.map((item) => [item.id, item]));
    for (const item of loaded.items) {
      if (item.state !== 'pending_upstream') continue;
      const dependencies = item.dependsOnItemIds
        .map((dependencyId) => itemById.get(dependencyId))
        .filter((dependency): dependency is DeliveryPlanItem => Boolean(dependency));
      const satisfied =
        dependencies.length === item.dependsOnItemIds.length &&
        dependencies.every((dependency) =>
          isDependencySatisfied(dependency, loaded.plan.unlockMode) &&
          dependency.publishedHeadSha !== null,
        );
      if (!satisfied) continue;

      const pins = dependencies.map((dependency) => {
        return {
          upstreamItemId: dependency.id,
          upstreamProjectId: dependency.projectId,
          repoRole: dependency.repoRole,
          headSha: dependency.publishedHeadSha,
          reviewUrl: dependency.publishedReviewUrl,
        };
      });
      const updated = await this.deps.deliveryPlanRepository.updatePlanItem({
        orgId,
        itemId: item.id,
        state: 'spec_authoring',
        pinnedUpstreamRefs: mergeUpstreamPins(item.pinnedUpstreamRefs, pins),
      });
      if (updated) updatedItems.set(updated.id, updated);
    }

    const dispatchResult = await this.dispatchReadyWaveItems(orgId, planId, actor);
    if (!dispatchResult) return null;
    for (const item of dispatchResult.items) updatedItems.set(item.id, item);
    return {
      ...dispatchResult,
      items: [...updatedItems.values()],
    };
  }
}
