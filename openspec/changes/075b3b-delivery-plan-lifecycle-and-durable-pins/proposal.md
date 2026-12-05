# Change 075b3b: Delivery Plan Spec-vs-Impl Lifecycle Separation, Durable Upstream Pins & Nullable Initiator

## Context & Problem Statement
Dual-engine Carbon Review of `v0.3.0` (`d711e14..ad569ec`) found four critical defects in the Cross-Repo Delivery Plan engine (`066a`):
1. **Premature `merged`/`completed` on Spec PR Merge (`apps/control-plane/src/delivery-plan-orchestrator.ts`)**: `dispatchReadyWaveItems` writes the `spec_authoring` run ID into `impl_run_id`. When the Spec PR opens or merges, `handleRunLifecycleEvent` transitions the item to `pr_open`/`merged` and marks the entire plan `completed` before any implementation run executes.
2. **Process-Local `this.lifecycleRefs` Lost Across Restarts/Replicas (`packages/db/src/delivery-plan-repo.ts`, `apps/control-plane/src/delivery-plan-orchestrator.ts`)**: Upstream `headSha` and `reviewUrl` live only in a process-local `Map`, so advancing Wave 2 on a restarted or sibling replica pins `headSha: null, reviewUrl: null`.
3. **Empty Requirement Body & Missing Pinned Upstream Refs (`apps/control-plane/src/delivery-plan-orchestrator.ts`, `apps/control-plane/src/spec-authoring-lifecycle.ts`)**: `product_requirement` intake drops the requirement snapshot markdown body (`issueSnapshot` empty) and `enrichSpecAuthoringClaimContext` drops `pinnedUpstreamRefs`.
4. **OIDC Bearer PG Foreign-Key Crash (`packages/db/src/delivery-plan-repo.ts`, `apps/control-plane/src/delivery-plan-routes.ts`)**: `delivery-plan-routes.ts` falls back to `FALLBACK_USER_ID = '00000000-0000-0000-0000-000000000001'`, failing PostgreSQL FK `23503` when `requestAuth.userId` is absent. (Migration `0010_v031_hardening.sql` has already added `spec_run_id`, `published_head_sha`, `published_review_url`, nullable `initiated_by_user_id`, and `initiated_by_subject`.)

## Proposed Changes
1. **Repository Schema Parity (`packages/db/src/delivery-plan-repo.ts`)**:
   - Extend `DeliveryPlan` with `initiatedByUserId: string | null` and `initiatedBySubject?: string | null`.
   - Extend `DeliveryPlanItem` with `specRunId: string | null`, `publishedHeadSha: string | null`, `publishedReviewUrl: string | null`.
   - Update both `InMemoryDeliveryPlanRepository` and `PgDeliveryPlanRepository` (`createPlan`, `updatePlanItem`, `findItemsByRunId`, row mappers) so `spec_run_id`, `published_head_sha`, `published_review_url`, nullable `initiated_by_user_id`, and `initiated_by_subject` are persisted and returned, and `findItemsByRunId` matches `spec_run_id = $2 OR impl_run_id = $2`.
2. **Remove `FALLBACK_USER_ID` (`apps/control-plane/src/delivery-plan-routes.ts`)**:
   - Pass `initiatedByUserId: requestAuth?.userId ?? null` and `initiatedBySubject: actor` to `createPlan` (and avoid passing `null` where `requirementComments.createComment` expects `string` — keep defect comment author safe when `userId` is null).
3. **Separate Spec vs Implementation Lifecycle & Durable Pins (`apps/control-plane/src/delivery-plan-orchestrator.ts`, `apps/control-plane/src/spec-authoring-lifecycle.ts`, `apps/control-plane/src/delivery-plan-orchestrator.test.ts`)**:
   - In `dispatchReadyWaveItems`, save the authoring run ID in `specRunId` (never `implRunId`), and store the requirement snapshot markdown (`snapshot.prdMarkdown`, `snapshot.solutionMarkdown`, and `context.defectDescription`) inside `intake.metadata.requirementSnapshotBody`.
   - In `handleRunLifecycleEvent`:
     - Accept optional `specId?: string`, `implRunId?: string`, and event kinds `'spec_pr_published' | 'spec_pr_merged' | 'pr_attested' | 'pr_merged' | 'failed'`.
     - Treat `'spec_pr_published'` (or `'pr_attested'` when `item.specRunId === event.runId && item.implRunId !== event.runId`) as transitioning the item to `'spec_pr_open'` (never `'pr_open'`, never unlocking implementation waves).
     - Treat `'spec_pr_merged'` (or `'pr_merged'` when `item.specRunId === event.runId && item.implRunId !== event.runId`) as recording `specId`/`implRunId` (when provided) and transitioning the item to `event.implRunId ? 'impl_running' : 'spec_ready'` (never `'merged'` or `'completed'`).
     - For implementation `'pr_attested'` / `'pr_merged'`, persist `publishedHeadSha` and `publishedReviewUrl` durably on `delivery_plan_items` via `updatePlanItem` (do not rely on process-local `lifecycleRefs`).
     - For `'failed'`, mark item `'failed'` and advance plan state to `'partial_failed'`.
   - In `advancePlan`, derive upstream pins from durable `dependency.publishedHeadSha` / `dependency.publishedReviewUrl` and block downstream wave unlock unless every satisfied dependency has a non-null `publishedHeadSha`.
   - In `spec-authoring-lifecycle.ts` (`enrichSpecAuthoringClaimContext`), populate `issueSnapshot.body` from `intake.metadata.requirementSnapshotBody` when present and expose `pinnedUpstreamRefs` from `intake.metadata.pinnedUpstreamRefs`.
   - Add comprehensive unit tests in `delivery-plan-orchestrator.test.ts` verifying: Spec PR open/merge transitions to `spec_pr_open`/`impl_running` (not `merged`/`completed`), durable `publishedHeadSha` pins survive a fresh `DeliveryPlanOrchestrator` instance (simulating restart/multi-replica), missing dependency SHA blocks unlock, `'failed'` marks plan `partial_failed`, and `enrichSpecAuthoringClaimContext` includes requirement body + `pinnedUpstreamRefs`.

## Target Paths
- `packages/db/src/delivery-plan-repo.ts`
- `apps/control-plane/src/delivery-plan-orchestrator.ts`
- `apps/control-plane/src/delivery-plan-orchestrator.test.ts`
- `apps/control-plane/src/delivery-plan-routes.ts`
- `apps/control-plane/src/spec-authoring-lifecycle.ts`

## Verification
- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/db test`
- `pnpm --filter @aidevos-open/control-plane test`

## Acceptance Criteria
- [ ] `DeliveryPlanItem` persists `specRunId`, `publishedHeadSha`, and `publishedReviewUrl`; `DeliveryPlan` stores nullable `initiatedByUserId` + `initiatedBySubject` (no `FALLBACK_USER_ID` FK crash).
- [ ] Spec PR open/merge never marks items `pr_open`/`merged` or plans `completed`; implementation `pr_attested`/`pr_merged` persist `publishedHeadSha`/`publishedReviewUrl` durably across fresh orchestrator instances; missing dependency SHA blocks downstream wave unlock; `'failed'` marks plan `partial_failed`.
- [ ] `enrichSpecAuthoringClaimContext` forwards non-empty requirement snapshot body and `pinnedUpstreamRefs` for `product_requirement` intakes.
- [ ] `pnpm build`, `pnpm typecheck`, `pnpm --filter @aidevos-open/db test`, and `pnpm --filter @aidevos-open/control-plane test` all pass cleanly.

## Security & Architecture Invariants
- Multi-replica determinism: zero process-local state required for cross-repo dependency pinning; fail-closed wave unlock whenever any upstream dependency lacks a durable `publishedHeadSha`.
