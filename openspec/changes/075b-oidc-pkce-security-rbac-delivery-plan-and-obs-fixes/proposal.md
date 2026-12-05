# Change 075b: OIDC PKCE Security, Maintainer RBAC, Delivery Plan Lifecycle, PG Rework Fix, Publisher & Multi-Replica Observability

## Context & Problem Statement
Dual-engine Carbon Review (`d711e14..ad569ec`) plus live PostgreSQL self-bootstrapping uncovered critical security, RBAC, lifecycle, persistence, and multi-replica defects across Control Plane and PostgreSQL:
1. **Live PostgreSQL `rework_loop` Crash (`packages/db/src/orchestration-repo.ts:831-833`)**: `SET source_ref = regexp_replace(source_ref, '/g[0-9]+$', '/g' || $3::text), generation = $3` causes PostgreSQL parameter type inference to bind `$3` as `text`, failing with `ERROR 42804: column "generation" is of type integer but expression is of type text` on every automatic verification/review rework!
2. **Maintainer RBAC Regression (`apps/control-plane/src/app.ts:1388,1422`)**: `isReviewerMutationRoute` enforces exact `approver` (`hasRequiredRole(id, 'approver')`), locking out `maintainer` (`operator`) users from comments, clarifications, defect mutations, and snapshot confirmation, while missing defect attachment and comment routes.
3. **Spec PR Completion 500 under `AUTH_MODE=oidc`/`local` (`apps/control-plane/src/app.ts:3911-3924`)**: Calling `resolveActor(request)` inside `WORKER_AUTH_TOKEN`-authenticated `/api/v1/worker/complete` throws `Missing verified account identity`, aborting Delivery Plan advancement and SSE updates.
4. **OIDC Browser PKCE Security & Session Defects (`apps/control-plane/src/app.ts`, `apps/control-plane/src/server.ts`, `apps/control-plane/src/auth/accounts.ts`, `apps/control-plane/src/auth/oidc.ts`)**:
   - Unverified email account takeover (`provisionOidcUser` links existing global user by `email` without requiring `email_verified === true` and hardcodes `provider: 'oidc'` instead of `oidcConfig.issuer`).
   - PKCE `state` is transferable across browsers (Login CSRF) because it is not bound to an `HttpOnly`, `SameSite=Lax` browser cookie nonce digest.
   - `GET /api/v1/auth/me` short-circuits in `AUTH_MODE=oidc` without returning `user`, `membership`, or `authMethod`.
   - Dual-role users with `['operator', 'approver']` lose `approver` via `selectHighestEnterpriseRole`, and Segregation of Duties (`ENFORCE_SEGREGATION_OF_DUTIES=true`) can be bypassed because Bearer uses `sub` while cookie session uses `email`.
   - `oidc.browserConfigured` reports `true` even when `OIDC_TOKEN_ENDPOINT` is missing.
5. **Delivery Plan Lifecycle & Multi-Replica Pins (`apps/control-plane/src/delivery-plan-orchestrator.ts`, `apps/control-plane/src/delivery-plan-routes.ts`, `apps/control-plane/src/spec-authoring-lifecycle.ts`, `apps/control-plane/src/app.ts`)**:
   - Stores `spec_authoring` run ID in `impl_run_id` and marks items `merged` / plan `completed` on Spec PR merge before implementation runs; `this.lifecycleRefs` is process-local memory (lost on restart/other replicas); `failed` run events are never wired; `product_requirement` intake drops requirement body (`issueSnapshot` empty); OIDC Bearer callers hit PG FK `23503` via `FALLBACK_USER_ID`.
6. **Publisher Persistence Fail-Closed (`apps/control-plane/src/publisher-service.ts`)**: Logs PG write errors and continues with remote Forge push/MR creation instead of failing closed on intent write failure and returning a retryable reconciliation error on final persistence failure.
7. **Multi-Replica Run Logs & Daily Token Budget (`apps/control-plane/src/observability.ts`, `apps/control-plane/src/app.ts`)**:
   - `PersistentRunLogStore` caches full JSON array per replica and overwrites shared object (causing cross-replica lost updates), updates cache before `putJson` succeeds, and allows a failed write to cascade-reject queued writes.
   - `TokenBudgetTracker` is process-local memory, `resolveDailyTokenBudget` caches stale values across replicas in `dailyTokenBudgets`, and `enqueueSpecAuthoringRun` skips budget admission checks.

## Proposed Changes
1. **Migration `0010_v031_hardening.sql` & PG Rework Fix (`packages/db/migrations/0010_v031_hardening.sql`, `packages/db/src/orchestration-repo.ts`, `packages/db/src/delivery-plan-repo.ts`, `packages/db/src/schema.test.ts`)**:
   - Fix `packages/db/src/orchestration-repo.ts:831-839` to explicitly cast `generation = $3::int` and `regexp_replace(source_ref, '/g[0-9]+$', '/g' || ($3::int)::text)` (so PostgreSQL never infers `$3` as `text`).
   - Add `packages/db/migrations/0010_v031_hardening.sql`:
     - Add `browser_binding_hash text` to `oidc_pkce_states`.
     - Add `spec_run_id uuid REFERENCES runs(id) ON DELETE SET NULL`, `published_head_sha text`, `published_review_url text` to `delivery_plan_items`.
     - Make `delivery_plans.initiated_by_user_id` nullable and add `initiated_by_subject text`.
     - Create `daily_token_usage (org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE, usage_day date NOT NULL, tokens_used bigint NOT NULL DEFAULT 0, updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (org_id, usage_day))` with `ENABLE ROW LEVEL SECURITY`, `FORCE ROW LEVEL SECURITY`, and org isolation policy.
   - Update `packages/db/src/delivery-plan-repo.ts` to persist and read `specRunId`, `publishedHeadSha`, `publishedReviewUrl`, and nullable `initiatedByUserId` / `initiatedBySubject`, matching both `spec_run_id` and `impl_run_id` in `findItemsByRunId`.
   - Update `packages/db/src/schema.test.ts` to verify `0010_v031_hardening.sql` (33 domain tables, FORCE RLS on `daily_token_usage`).
2. **OIDC PKCE Browser Cookie Binding, Email Verification, `/auth/me`, Dual-Role & SoD (`apps/control-plane/src/app.ts`, `apps/control-plane/src/server.ts`, `apps/control-plane/src/auth/accounts.ts`, `apps/control-plane/src/auth/oidc.ts`, `apps/control-plane/src/oidc-browser.test.ts`)**:
   - On `GET /api/v1/auth/oidc/login`, generate a cryptographic binding nonce, set short-lived `HttpOnly; SameSite=Lax; Path=/api/v1/auth/oidc/callback` cookie (`aidevos_oidc_binding`), and store its SHA-256 digest in `oidc_pkce_states.browser_binding_hash`. On callback, require the cookie and atomically consume the state only when `browser_binding_hash` matches; clear the binding cookie.
   - Require `email_verified === true` before linking an OIDC identity to an existing user by email, and pass `provider: oidcConfig.issuer` (instead of hardcoded `'oidc'`) to `provisionOidcUser`.
   - Fix `GET /api/v1/auth/me` to always include `user`, `membership`, and `authMethod` whenever `requestAuth.get(request)` is present (including `AUTH_MODE=oidc` sessions).
   - Preserve multi-role `approver` grants (do not strip `approver` when a user holds both `operator` and `approver` claims; store/carry session roles or honor `approver` alongside `maintainer`), and canonicalize SoD actor comparison using a shared canonical subject/userId so Bearer (`sub`) and cookie session (`email`) cannot bypass `ENFORCE_SEGREGATION_OF_DUTIES=true`.
   - In `server.ts` and `/api/v1/auth/status`, require `tokenEndpoint` alongside `clientId`, `redirectUri`, and `authorizationEndpoint` before reporting `oidc.browserConfigured: true`.
3. **Maintainer RBAC & Spec PR Complete Fix (`apps/control-plane/src/app.ts`, `apps/control-plane/src/app.test.ts`, `apps/control-plane/src/collaboration-routes.test.ts`)**:
   - Allow `operator` OR `approver` (or `org_admin`) on `isReviewerMutationRoute`, and include defect attachment and comment endpoints in route classification, while keeping strict `approver` enforcement on `/approve` and `/reject`.
   - In `POST /api/v1/worker/complete`, pass `'control-plane-publisher'` (never `resolveActor(request)`) when emitting `spec_pr_published` lifecycle events to `deliveryPlanOrchestrator`.
4. **Delivery Plan Lifecycle Separation, Durable Pins & Failure Propagation (`apps/control-plane/src/delivery-plan-orchestrator.ts`, `apps/control-plane/src/delivery-plan-routes.ts`, `apps/control-plane/src/spec-authoring-lifecycle.ts`, `apps/control-plane/src/app.ts`, `apps/control-plane/src/delivery-plan-orchestrator.test.ts`)**:
   - Track `specRunId` separately from `implRunId` on `delivery_plan_items`. On `spec_pr_published`, keep item in spec phase (`spec_pr_open` or `spec_authoring`, never unlocking `impl` waves); on `spec_pr_merged` inside `executeSpecMergeHandoff`, persist `specId` and the new implementation run's `implRunId` and transition item to `impl_running`; only transition to `pr_open` / `merged` and unlock downstream waves from the implementation run's `pr_attested` / `pr_merged` events.
   - Persist `publishedHeadSha` and `publishedReviewUrl` on `delivery_plan_items` instead of relying on process-local `lifecycleRefs`, and block downstream wave unlock until every dependency has a durable `headSha`.
   - Pass full requirement snapshot markdown / defect description into `product_requirement` intake metadata/snapshot so `enrichSpecAuthoringClaimContext` supplies a non-empty `issueSnapshot` and `pinnedUpstreamRefs`.
   - Wire `deliveryPlanOrchestrator.handleRunLifecycleEvent({ ..., kind: 'failed' })` when runs fail in `/api/v1/worker/complete` and lease reaper, and stop using `FALLBACK_USER_ID` when `requestAuth.userId` is absent (store `initiatedByUserId: null` + `initiatedBySubject: actor`).
5. **Publisher Fail-Closed Persistence (`apps/control-plane/src/publisher-service.ts`, `apps/control-plane/src/publisher-service.test.ts`)**:
   - When `this.deps.pgRepo` is configured, fail closed (throw and abort before remote Forge `pushExact`/`upsertReview`) if initial `upsertPullRequestIntent` fails; if final `open` state persistence fails after remote upsert, retain reconciling state and throw a retryable reconciliation error rather than silently returning success.
6. **Multi-Replica `PersistentRunLogStore` & PG-Backed `TokenBudgetTracker` (`apps/control-plane/src/observability.ts`, `apps/control-plane/src/observability.test.ts`, `apps/control-plane/src/app.ts`)**:
   - Make `PersistentRunLogStore` multi-replica safe: write each append as an immutable append-only chunk object (or read-merge with unique chunk keys / shared manifest, updating cache only after `putJson` succeeds, and chaining `previous.catch(() => undefined).then(...)` so one failed write never poisons subsequent appends; re-reading shared storage on `getEntries` so sibling replicas observe new entries).
   - Add PG-backed daily UTC token usage persistence (`daily_token_usage` upsert/select) to `TokenBudgetTracker` (falling back to in-memory only when `pgPool` is absent), make `resolveDailyTokenBudget` read directly from PG when `pgPool` is present (supporting both nested `engineeringCapacityPolicy` and legacy flat rows), and enforce `tokenBudgetTracker.checkBudget` inside `enqueueSpecAuthoringRun`.

## Target Paths
- `packages/db/migrations/0010_v031_hardening.sql`
- `packages/db/src/orchestration-repo.ts`
- `packages/db/src/delivery-plan-repo.ts`
- `packages/db/src/schema.test.ts`
- `apps/control-plane/src/server.ts`
- `apps/control-plane/src/auth/accounts.ts`
- `apps/control-plane/src/auth/oidc.ts`
- `apps/control-plane/src/app.ts`
- `apps/control-plane/src/delivery-plan-orchestrator.ts`
- `apps/control-plane/src/delivery-plan-routes.ts`
- `apps/control-plane/src/spec-authoring-lifecycle.ts`
- `apps/control-plane/src/publisher-service.ts`
- `apps/control-plane/src/observability.ts`
- `apps/control-plane/src/app.test.ts`
- `apps/control-plane/src/oidc-browser.test.ts`
- `apps/control-plane/src/collaboration-routes.test.ts`
- `apps/control-plane/src/delivery-plan-orchestrator.test.ts`
- `apps/control-plane/src/publisher-service.test.ts`
- `apps/control-plane/src/observability.test.ts`

## Verification
- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/db test`
- `pnpm --filter @aidevos-open/control-plane test`

## Acceptance Criteria
- [ ] `packages/db/src/orchestration-repo.ts` casts `$3::int` in `rework_loop` so PostgreSQL never fails with `42804` (`integer` vs `text`), and `0010_v031_hardening.sql` adds `browser_binding_hash`, durable delivery plan columns, nullable `initiated_by_user_id`, and RLS-enforced `daily_token_usage`.
- [ ] OIDC PKCE callback rejects missing/mismatched `HttpOnly SameSite=Lax` browser binding cookies, requires `email_verified === true` before linking existing accounts by email, keys identities by `oidcConfig.issuer`, returns `user`/`membership`/`authMethod` from `GET /api/v1/auth/me` in `oidc` mode, preserves `approver` for dual-role users, enforces SoD across Bearer and session tokens, and requires `OIDC_TOKEN_ENDPOINT` for `browserConfigured`.
- [ ] Maintainers (`operator`) can execute collaboration mutations (including defect comments/attachments) while `/approve` and `/reject` remain strictly `approver`-gated; `/api/v1/worker/complete` never calls `resolveActor(request)` on `spec_pr_published`.
- [ ] Delivery Plan items track `specRunId` separately from `implRunId`, advance to `impl_running` on Spec PR merge, persist upstream `headSha`/`reviewUrl` durably without process-local memory, propagate run failures, supply non-empty `issueSnapshot` + `pinnedUpstreamRefs` to spec authoring, and work for OIDC Bearer callers without FK `23503`.
- [ ] `TrustedEvidenceAndPublisher` fails closed if PG intent write fails before remote Forge push and returns a retryable reconciliation error if final `open` persistence fails.
- [ ] Two `PersistentRunLogStore` instances sharing one `ObjectStore` do not overwrite or lose each other's log entries, and `TokenBudgetTracker` supports PG-backed UTC daily totals and enforces budget admission on `enqueueSpecAuthoringRun`.
- [ ] `pnpm build`, `pnpm typecheck`, `pnpm --filter @aidevos-open/db test`, and `pnpm --filter @aidevos-open/control-plane test` all pass cleanly.

## Security & Architecture Invariants
- Fail-closed production auth posture: zero unverified-email account takeover, zero cross-browser PKCE Login CSRF, zero SoD bypass across auth methods, zero `dev` fallback in `AUTH_MODE=oidc`.
- Multi-tenant RLS invariant preserved on new `daily_token_usage` table (`ENABLE` + `FORCE ROW LEVEL SECURITY`).
