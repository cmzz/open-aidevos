# Proposal: Delivery Plan Execution Engine & Cross-Repo Wave Orchestration

## Motivation

`POST /api/v1/delivery-plans` and `POST /api/v1/requirements/:slug/defects/:defectId/dispatch-bugfix` currently persist rows in `delivery_plans` and `delivery_plan_items` with `issue_intake_id = null`, `spec_id = null`, and `impl_run_id = null`, without creating `issue_intakes`, dispatching `spec_authoring` runs, pinning upstream SHAs, or unlocking Wave N+1 items upon upstream PR attestation or merge. In addition, `IssueIntakeSourceKind` in `packages/db/src/issue-intake-repo.ts` omits `product_requirement` even though `0008_delivery_plans.sql` already allows it.

This change wires the full backend Delivery Plan Execution Engine so creating a delivery plan or dispatching a 1-click defect bugfix genuinely executes Wave 1 and automatically pins upstream refs and unlocks downstream waves as PRs are attested or merged.

## Target Paths

- packages/db/src/issue-intake-repo.ts
- packages/db/src/delivery-plan-repo.ts
- packages/db/src/delivery-plan-repo.test.ts
- apps/control-plane/src/delivery-plan-orchestrator.ts
- apps/control-plane/src/delivery-plan-routes.ts
- apps/control-plane/src/app.ts
- apps/control-plane/src/delivery-plan-orchestrator.test.ts

## Design

### 1. Database Repository Extensions

- In `packages/db/src/issue-intake-repo.ts`:
  - Extend `IssueIntakeSourceKind` to include `'product_requirement'`.
  - Support optional `deliveryPlanItemId?: string | null` on `IssueIntakeRow` and `UpsertIssueIntakeInput`, persisting and mapping `delivery_plan_item_id` when provided (keeping backward compatibility with existing callers).
- In `packages/db/src/delivery-plan-repo.ts`:
  - Extend `DeliveryPlanRepository` (both `PgDeliveryPlanRepository` and `InMemoryDeliveryPlanRepository`) with:
    - `updatePlanItem(input: { orgId: string; itemId: string; state?: DeliveryPlanItemState; issueIntakeId?: string | null; specId?: string | null; implRunId?: string | null; pinnedUpstreamRefs?: Array<Record<string, unknown>> }): Promise<DeliveryPlanItem | null>`
    - `updatePlanState(orgId: string, planId: string, state: DeliveryPlanState): Promise<DeliveryPlan | null>`
    - `findItemsByRunId(orgId: string, runId: string): Promise<DeliveryPlanItem[]>`
    - `findItemsByIssueIntakeId(orgId: string, issueIntakeId: string): Promise<DeliveryPlanItem[]>`
  - Eliminate the N+1 query in `PgDeliveryPlanRepository.listPlans` by loading all items for listed plans in a single query (`WHERE org_id = $1 AND plan_id = ANY($2::uuid[])`).
- Add `packages/db/src/delivery-plan-repo.test.ts` verifying plan creation, item updates, plan state updates, run/intake lookup, and `markUpstreamStaleForRequirement`.

### 2. Dedicated `DeliveryPlanOrchestrator`

Create `apps/control-plane/src/delivery-plan-orchestrator.ts` implementing `DeliveryPlanOrchestrator` with injected dependencies (`deliveryPlanRepository`, `requirementRepository`, `issueIntakeRepository`, `dispatchSpecAuthoringItem`):
- `dispatchReadyWaveItems(orgId, planId, actor, context?)`:
  - Loads the plan and its items, identifies items in `spec_authoring` state with `issueIntakeId === null` whose `dependsOnItemIds` are all satisfied according to `plan.unlockMode`.
  - For each ready item, creates a `product_requirement` issue intake (setting `deliveryPlanItemId: item.id`, descriptive title referencing requirement slug/version/role or defect title, and metadata containing `productId`, `requirementId`, `snapshotId`, `snapshotSha`, `planId`, `planItemId`, `pinnedUpstreamRefs`, and optional `defectId`), invokes `dispatchSpecAuthoringItem` to enqueue the `spec_authoring` run, and updates the plan item with `issueIntakeId` and `implRunId` (if returned).
  - If dispatching a single item fails, records the error, transitions that item to `'failed'`, and updates the plan state to `'partial_failed'` without aborting sibling items in the same wave.
- `handleRunLifecycleEvent({ orgId, runId, kind: 'pr_attested' | 'pr_merged' | 'failed', headSha, reviewUrl, actor })`:
  - Finds matching plan items via `findItemsByRunId` (and optionally via `issueIntakeId`), transitions the item state (`pr_open` on `pr_attested`, `merged` on `pr_merged`, `failed` on `failed`).
  - Evaluates all `pending_upstream` items in the affected plan whose `dependsOnItemIds` are now satisfied (`merged` for `on_pr_merged`; `pr_open` or `merged` for `on_pr_attested`).
  - Appends upstream pin records (`{ upstreamItemId, upstreamProjectId, repoRole, headSha, reviewUrl }`) into each unlocked downstream item's `pinnedUpstreamRefs`, transitions it to `spec_authoring`, and dispatches it via `dispatchReadyWaveItems`.
  - Recomputes and persists overall `delivery_plans.state` (`completed` when all items are `merged`; `partial_failed` when any item is `failed`; `awaiting_merge` when all items are `pr_open` or `merged` with at least one `pr_open`; otherwise `running`).
- `advancePlan(orgId, planId, actor)`: idempotent reconcile/advance operation that unlocks any satisfied `pending_upstream` items, dispatches any undispatched ready items, and recomputes plan state.

### 3. Control-Plane Route & Lifecycle Wiring

- In `apps/control-plane/src/delivery-plan-routes.ts`:
  - Add optional `orchestrator?: DeliveryPlanOrchestrator` to `DeliveryPlanRouteDeps`.
  - Call `orchestrator.dispatchReadyWaveItems(...)` inside `POST /api/v1/delivery-plans` and `POST /api/v1/requirements/:slug/defects/:defectId/dispatch-bugfix` (linking `linkedIssueIntakeId` on the defect when created), returning the updated `{ plan, items }` plus `dispatchedItemIds` and `errors`.
  - Register `POST /api/v1/delivery-plans/:planId/advance` (requiring `maintainer` role) returning the advanced plan and dispatch summary.
- In `apps/control-plane/src/app.ts`:
  - Instantiate `DeliveryPlanOrchestrator` backed by `deliveryPlanRepository`, `requirementRepository`, `issueIntakeRepository`, and the control plane's existing `spec_authoring` run dispatch helper, and pass it into `registerDeliveryPlanRoutes`.
  - Invoke `deliveryPlanOrchestrator.handleRunLifecycleEvent` with `kind: 'pr_attested'` after a run's PR is successfully published/attested, and with `kind: 'pr_merged'` inside the `review_merged` webhook handler so multi-repo waves advance automatically.
- Add `apps/control-plane/src/delivery-plan-orchestrator.test.ts` testing Wave 1 auto-dispatch, defect bugfix auto-dispatch + defect linkage, `on_pr_merged` vs `on_pr_attested` wave unlocking with pinned upstream SHAs, partial failure handling, completion state transition, and `POST /api/v1/delivery-plans/:planId/advance`.

## Acceptance Criteria

1. `IssueIntakeSourceKind` includes `'product_requirement'` and `deliveryPlanItemId` is supported by `PgIssueIntakeRepository`.
2. `DeliveryPlanRepository` supports `updatePlanItem`, `updatePlanState`, `findItemsByRunId`, and `findItemsByIssueIntakeId` in both Postgres and in-memory implementations, and `PgDeliveryPlanRepository.listPlans` avoids N+1 item queries.
3. `POST /api/v1/delivery-plans` and `POST /api/v1/requirements/:slug/defects/:defectId/dispatch-bugfix` automatically create `product_requirement` issue intakes and dispatch Wave 1 runs via `DeliveryPlanOrchestrator` (never leaving Wave 1 items orphaned with null `issueIntakeId`).
4. Upstream `pr_attested` and `pr_merged` lifecycle events pin upstream `headSha` refs into downstream items, unlock Wave N+1 according to `unlockMode`, dispatch downstream runs, and transition the plan to `completed` once all items merge.
5. `POST /api/v1/delivery-plans/:planId/advance` is registered, role-checked (`maintainer+`), and idempotently reconciles/advances a plan.
6. New unit tests in `packages/db/src/delivery-plan-repo.test.ts` and `apps/control-plane/src/delivery-plan-orchestrator.test.ts` pass along with full workspace `pnpm build`, `pnpm typecheck`, and tests.

## Verification

- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/db test`
- `pnpm --filter @aidevos-open/control-plane test`
