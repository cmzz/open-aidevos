# Change 075b3: Delivery Plan Lifecycle Separation, Durable Upstream Pins, Token Column Fix & Docs Guard 0.3.1 Parity

## Context & Problem Statement
Dual-engine Carbon Review of `v0.3.0` (`d711e14..ad569ec`) identified critical Delivery Plan lifecycle and multi-replica defects plus two post-merge parity fixes:
1. **Delivery Plan Marks Implementation Merged on Spec PR Merge & Loses Upstream Pins Across Replicas (`packages/db/src/delivery-plan-repo.ts`, `apps/control-plane/src/delivery-plan-orchestrator.ts`, `apps/control-plane/src/delivery-plan-routes.ts`, `apps/control-plane/src/spec-authoring-lifecycle.ts`)**:
   - `delivery-plan-orchestrator.ts` stores the `spec_authoring` run ID in `impl_run_id` and marks items `pr_open`/`merged` and plans `completed` on Spec PR events before implementation runs exist.
   - `this.lifecycleRefs` is process-local memory, so Wave 2 advancement after restart or on a sibling replica pins `headSha: null, reviewUrl: null`.
   - `product_requirement` intake drops the requirement snapshot body (`issueSnapshot` empty) and `enrichSpecAuthoringClaimContext` omits `pinnedUpstreamRefs`.
   - `delivery-plan-routes.ts` falls back to `FALLBACK_USER_ID = '00000000-0000-0000-0000-000000000001'`, crashing with PostgreSQL FK `23503` for OIDC Bearer callers without a `users.id`.
2. **`daily_token_usage` Column Name Alignment (`apps/control-plane/src/observability.ts`, `apps/control-plane/src/observability.test.ts`)**: `TokenBudgetTracker` queries column `tokens` instead of `tokens_used` defined in `0010_v031_hardening.sql`.
3. **Docs Guard `0.3.1` Parity & Worker Private-Model Guard (`packages/openspec/src/docs-guard.test.ts`)**: `075c` bumped Helm Chart/images to `0.3.1`, and `075a` removed all private `auto/gpt-`/`1zheai/` model fallbacks from `apps/worker/src/`; `docs-guard.test.ts` should assert `0.3.1` Helm parity and also scan `apps/worker/src/` for `1zheai/` and `auto/gpt-`.

## Proposed Changes
1. **Durable Delivery Plan Columns & Nullable Initiator (`packages/db/src/delivery-plan-repo.ts`, `apps/control-plane/src/delivery-plan-routes.ts`)**:
   - Extend `DeliveryPlanItem` and `DeliveryPlanRepository` (both `InMemoryDeliveryPlanRepository` and `PgDeliveryPlanRepository`) with `specRunId: string | null`, `publishedHeadSha: string | null`, `publishedReviewUrl: string | null`, and nullable `initiatedByUserId: string | null` + `initiatedBySubject: string | null` on `DeliveryPlan`.
   - Update `findItemsByRunId` to match `spec_run_id = $2 OR impl_run_id = $2`.
   - Update `delivery-plan-routes.ts` to pass `initiatedByUserId: requestAuth?.userId ?? null` and `initiatedBySubject: actor` instead of `FALLBACK_USER_ID`.
2. **Delivery Plan Spec vs Implementation Lifecycle & Non-Empty Requirement Body (`apps/control-plane/src/delivery-plan-orchestrator.ts`, `apps/control-plane/src/spec-authoring-lifecycle.ts`, `apps/control-plane/src/delivery-plan-orchestrator.test.ts`)**:
   - Store the authoring run ID in `specRunId` (never `implRunId`).
   - Support distinct lifecycle events on `handleRunLifecycleEvent`:
     - `'spec_pr_published'` -> transitions item to `'spec_pr_open'` (never `'pr_open'`, never unlocking implementation waves).
     - `'spec_pr_merged'` -> records `specId` and `implRunId` (when provided) and transitions item to `'impl_running'` (or `'spec_ready'` if `implRunId` is absent), never `'merged'`.
     - `'pr_attested'` / `'pr_merged'` -> only advance implementation runs (`item.implRunId === event.runId`, or fallback when no `specRunId` collision), persisting `publishedHeadSha` and `publishedReviewUrl` durably in `deliveryPlanRepository.updatePlanItem(...)` (removing process-local `this.lifecycleRefs` as the source of truth).
     - `'failed'` -> transitions item to `'failed'` and updates plan state to `'partial_failed'`.
   - In `advancePlan`, read durable `dependency.publishedHeadSha` / `dependency.publishedReviewUrl` and block downstream wave unlock until every satisfied dependency has a non-null `publishedHeadSha`.
   - In `dispatchReadyWaveItems`, embed requirement snapshot markdown (`snapshot.prdMarkdown` / `snapshot.solutionMarkdown` / `context.defectDescription`) into `intake.metadata.requirementSnapshotBody` and pass it + `pinnedUpstreamRefs` through `enrichSpecAuthoringClaimContext` (`spec-authoring-lifecycle.ts`) so `issueSnapshot` has a non-empty body and `pinnedUpstreamRefs`.
   - Add thorough unit tests in `delivery-plan-orchestrator.test.ts` verifying Spec PR merge moves item to `impl_running` (NOT `merged`/`completed`), durable pins survive a fresh orchestrator instance (simulating restart/sibling replica), `failed` events mark plan `partial_failed`, and non-empty `issueSnapshot` + `pinnedUpstreamRefs` are forwarded.
3. **Fix `daily_token_usage.tokens_used` Column Name (`apps/control-plane/src/observability.ts`, `apps/control-plane/src/observability.test.ts`)**:
   - Update `TokenBudgetTracker.recordUsageDurable` and `getDailyUsageDurable` SQL queries to use `tokens_used` (matching `0010_v031_hardening.sql`, updating `updated_at = now()` on conflict) and update the mock-PG unit test in `observability.test.ts`.
4. **Docs Guard `0.3.1` Parity & Worker Source Scan (`packages/openspec/src/docs-guard.test.ts`)**:
   - Update Helm chart/image version assertions from `0.3.0` to `0.3.1` (and `open-aidevos-sandbox-node-codex:0.3.1`) and add `apps/worker/src` to the private model string (`1zheai/`, `auto/gpt-`) scan.

## Target Paths
- `packages/db/src/delivery-plan-repo.ts`
- `apps/control-plane/src/delivery-plan-orchestrator.ts`
- `apps/control-plane/src/delivery-plan-orchestrator.test.ts`
- `apps/control-plane/src/delivery-plan-routes.ts`
- `apps/control-plane/src/spec-authoring-lifecycle.ts`
- `apps/control-plane/src/observability.ts`
- `apps/control-plane/src/observability.test.ts`
- `packages/openspec/src/docs-guard.test.ts`

## Verification
- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/db test`
- `pnpm --filter @aidevos-open/openspec test`
- `pnpm --filter @aidevos-open/control-plane test`

## Acceptance Criteria
- [ ] `DeliveryPlanItem` persists `specRunId`, `publishedHeadSha`, and `publishedReviewUrl`, and `DeliveryPlan` accepts nullable `initiatedByUserId` + `initiatedBySubject` (no `FALLBACK_USER_ID` FK crash).
- [ ] Spec PR publish/merge transitions items to `spec_pr_open`/`impl_running` (never `merged`/`completed`); downstream wave unlock reads durable `publishedHeadSha` across fresh orchestrator instances and blocks if any dependency SHA is missing; `failed` events propagate to `partial_failed`; `product_requirement` intake forwards requirement body and `pinnedUpstreamRefs`.
- [ ] `TokenBudgetTracker` queries `daily_token_usage.tokens_used` matching `0010_v031_hardening.sql`.
- [ ] `packages/openspec/src/docs-guard.test.ts` passes with `0.3.1` Helm parity and scans `apps/worker/src/` for zero `1zheai/` or `auto/gpt-` strings.
- [ ] `pnpm build`, `pnpm typecheck`, and unit tests for `db`, `openspec`, and `control-plane` all pass cleanly.

## Security & Architecture Invariants
- Multi-replica determinism: zero process-local state required for cross-repo wave pinning or token quota enforcement.
- Fail-closed dependency unlock: downstream waves never dispatch with `headSha: null`.
