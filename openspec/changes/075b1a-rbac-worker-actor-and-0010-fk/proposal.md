# Change 075b1a: Migration 0010 Composite FK, Maintainer RBAC, Worker Actor & OIDC /auth/me Payload

## Context & Problem Statement
Four targeted `v0.3.1` release blockers require surgical fixes across migration `0010` and `apps/control-plane/src/app.ts`:
1. **Migration `0010` Composite FK (`packages/db/migrations/0010_v031_hardening.sql`, `packages/db/src/schema.test.ts`)**: `runs` has composite `PRIMARY KEY (org_id, id)`, so `spec_run_id uuid REFERENCES runs(id)` fails on live PostgreSQL 16. It must use `ADD COLUMN IF NOT EXISTS spec_run_id uuid` plus composite `FOREIGN KEY (org_id, spec_run_id) REFERENCES runs(org_id, id) ON DELETE SET NULL`.
2. **Maintainer RBAC Regression (`apps/control-plane/src/app.ts:1388,1422`)**: `isReviewerMutationRoute` checks exact `approver`, returning HTTP `403` to `maintainer` (`operator`) users on run comments, clarifications, defect mutations, and snapshot confirmations, and omits defect comment/attachment mutation routes.
3. **Spec PR Complete 500 under `AUTH_MODE=oidc`/`local` (`apps/control-plane/src/app.ts:3911-3924`)**: Calling `resolveActor(request)` inside `WORKER_AUTH_TOKEN`-authenticated `/api/v1/worker/complete` throws `Missing verified account identity`.
4. **`GET /api/v1/auth/me` Strips `user`/`membership`/`authMethod` in `AUTH_MODE=oidc` (`apps/control-plane/src/app.ts:1849-1869`)**: Short-circuiting `if (authMode === 'oidc') return { authMode, identity }` causes the Web UI to show `dev-operator@local` and `Organization role: None` for logged-in OIDC sessions.

## Proposed Changes
1. **Fix Migration `0010` Composite FK (`packages/db/migrations/0010_v031_hardening.sql`, `packages/db/src/schema.test.ts`)**:
   - Replace inline `REFERENCES runs(id)` with `ADD COLUMN IF NOT EXISTS spec_run_id uuid` and an idempotent `DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'delivery_plan_items_org_spec_run_fkey') THEN ALTER TABLE delivery_plan_items ADD CONSTRAINT delivery_plan_items_org_spec_run_fkey FOREIGN KEY (org_id, spec_run_id) REFERENCES runs(org_id, id) ON DELETE SET NULL; END IF; END $$;` block.
   - Update `packages/db/src/schema.test.ts` to assert `FOREIGN KEY (org_id, spec_run_id) REFERENCES runs(org_id, id) ON DELETE SET NULL`.
2. **Restore Maintainer Collaboration RBAC, Fix `/worker/complete` Actor & Fix OIDC `/auth/me` (`apps/control-plane/src/app.ts`)**:
   - In `isReviewerMutationRoute`, include defect comment and defect attachment endpoints alongside run comments, clarifications, spec revisions, defect mutations, and snapshot confirmations; authorize when `hasRequiredRole(id, 'operator') || hasRequiredRole(id, 'approver')` (keeping `/approve` and `/reject` strictly requiring `hasRequiredRole(id, 'approver')`).
   - In `POST /api/v1/worker/complete`, pass `'control-plane-publisher'` instead of `resolveActor(request)` to `deliveryPlanOrchestrator.handleRunLifecycleEvent(...)`.
   - In `GET /api/v1/auth/me`, remove the early `if (authMode === 'oidc')` short-circuit so whenever `requestAuth.get(request)` is present (including OIDC browser sessions), the response includes `{ authMode, identity, authMethod, user, membership }`.
3. **Unit Tests (`apps/control-plane/src/collaboration-routes.test.ts`, `apps/control-plane/src/app.test.ts`)**:
   - Verify `maintainer` (`operator`) succeeds on collaboration mutations (including defect comments/attachments) while `/approve` & `/reject` remain strictly `approver`-gated.
   - Verify `/api/v1/worker/complete` `spec_pr_published` succeeds without HTTP 500 in `AUTH_MODE=oidc`/`local`, and `GET /api/v1/auth/me` returns `user`, `membership`, and `authMethod` for OIDC sessions.

## Target Paths
- `packages/db/migrations/0010_v031_hardening.sql`
- `packages/db/src/schema.test.ts`
- `apps/control-plane/src/app.ts`
- `apps/control-plane/src/collaboration-routes.test.ts`
- `apps/control-plane/src/app.test.ts`

## Verification
- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/db test`
- `pnpm --filter @aidevos-open/control-plane test`

## Acceptance Criteria
- [ ] `0010_v031_hardening.sql` uses composite `FOREIGN KEY (org_id, spec_run_id) REFERENCES runs(org_id, id) ON DELETE SET NULL` and `schema.test.ts` asserts it.
- [ ] Maintainers (`operator`) succeed on collaboration mutations (including defect comments/attachments) while `/approve` and `/reject` strictly require `approver`.
- [ ] `/api/v1/worker/complete` never calls `resolveActor(request)` on `spec_pr_published`, and `GET /api/v1/auth/me` returns `user`, `membership`, and `authMethod` for OIDC sessions.
- [ ] `pnpm build`, `pnpm typecheck`, `pnpm --filter @aidevos-open/db test`, and `pnpm --filter @aidevos-open/control-plane test` all pass cleanly.

## Security & Architecture Invariants
- Strict `approver` separation preserved on `/approve` and `/reject`; zero dev identity fallback in `AUTH_MODE=oidc`.
