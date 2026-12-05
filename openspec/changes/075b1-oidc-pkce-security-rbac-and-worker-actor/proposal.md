# Change 075b1: OIDC PKCE Browser Binding & Security, Maintainer RBAC, Worker Actor & Migration 0010 Composite FK Fix

## Context & Problem Statement
Dual-engine Carbon Review of `v0.3.0` (`d711e14..ad569ec`) plus live PostgreSQL migration verification identified critical authentication, RBAC, worker completion, and schema FK defects:
1. **Migration `0010_v031_hardening.sql` Composite FK (`packages/db/migrations/0010_v031_hardening.sql`, `packages/db/src/schema.test.ts`)**: `runs` has composite primary key `PRIMARY KEY (org_id, id)` (`0001_initial.sql`), so `spec_run_id uuid REFERENCES runs(id)` fails on live PostgreSQL 16 with `there is no unique constraint matching given keys for referenced table "runs"`. It must declare `spec_run_id uuid` and a composite `FOREIGN KEY (org_id, spec_run_id) REFERENCES runs(org_id, id) ON DELETE SET NULL` (matching `0008_delivery_plans.sql`).
2. **Maintainer RBAC Regression (`apps/control-plane/src/app.ts:1388,1422`)**: `isReviewerMutationRoute` requires exact `approver`, locking out `maintainer` (`operator`) users from comments, clarifications, defect mutations, and snapshot confirmation, while missing defect attachment and comment endpoints.
3. **Spec PR Complete 500 under `AUTH_MODE=oidc`/`local` (`apps/control-plane/src/app.ts:3911-3924`)**: Calling `resolveActor(request)` inside `WORKER_AUTH_TOKEN`-authenticated `/api/v1/worker/complete` throws `Missing verified account identity`.
4. **OIDC Browser PKCE Security & Session Defects (`apps/control-plane/src/app.ts`, `apps/control-plane/src/server.ts`, `apps/control-plane/src/auth/accounts.ts`)**:
   - Unverified email account takeover: links existing global user by `email` without requiring `email_verified === true`, and hardcodes `provider: 'oidc'` instead of `oidcConfig.issuer`.
   - Cross-browser PKCE Login CSRF: PKCE `state` is consumed by query parameter alone without binding to an `HttpOnly`, `SameSite=Lax` browser cookie nonce digest.
   - `GET /api/v1/auth/me` short-circuits in `AUTH_MODE=oidc`, omitting `user`, `membership`, and `authMethod`.
   - Dual-role `['operator', 'approver']` collapses to `maintainer` -> `['operator']`, stripping `approver`; Bearer uses `sub` while cookie session uses `email`, allowing Segregation of Duties (`ENFORCE_SEGREGATION_OF_DUTIES=true`) self-approval bypass.
   - `oidc.browserConfigured` reports `true` even when `OIDC_TOKEN_ENDPOINT` is missing.

## Proposed Changes
1. **Fix Migration `0010` Composite FK (`packages/db/migrations/0010_v031_hardening.sql`, `packages/db/src/schema.test.ts`)**:
   - Replace `ADD COLUMN IF NOT EXISTS spec_run_id uuid REFERENCES runs(id) ON DELETE SET NULL` with `ADD COLUMN IF NOT EXISTS spec_run_id uuid` and a conditional/idempotent composite foreign key constraint `delivery_plan_items_org_spec_run_fkey` (`FOREIGN KEY (org_id, spec_run_id) REFERENCES runs(org_id, id) ON DELETE SET NULL`).
   - Update `packages/db/src/schema.test.ts` to assert the composite `FOREIGN KEY (org_id, spec_run_id) REFERENCES runs(org_id, id)` syntax.
2. **OIDC PKCE Cookie Binding, `email_verified`, `issuer`, `/auth/me`, Dual-Role & SoD (`apps/control-plane/src/server.ts`, `apps/control-plane/src/auth/accounts.ts`, `apps/control-plane/src/app.ts`)**:
   - In `auth/accounts.ts`, extend `OidcPkceStateRecord` / `saveOidcState` / `consumeOidcState` (both in-memory and PostgreSQL `oidc_pkce_states.browser_binding_hash`) to store and atomically verify `browserBindingHash`; in `provisionOidcUser`, require `emailVerified === true` before linking to an existing user by email.
   - On `GET /api/v1/auth/oidc/login` (`app.ts`), generate a random binding nonce, set `aidevos_oidc_binding=<nonce>; HttpOnly; SameSite=Lax; Path=/api/v1/auth/oidc/callback` (plus `Secure` when HTTPS), and save `sha256(nonce)` in `browserBindingHash`. On callback, require the cookie and reject missing/mismatched digests; clear the cookie after consumption; pass `provider: oidcConfig.issuer` and `emailVerified: profile.emailVerified` to `provisionOidcUser`.
   - Remove the early `if (authMode === 'oidc')` short-circuit in `GET /api/v1/auth/me` so authenticated OIDC sessions return `{ authMode, identity, authMethod, user, membership }`.
   - Preserve `approver` capability for OIDC users holding both `operator` and `approver` claims (persist granted OIDC roles on the session or honor `approver` alongside `maintainer` in `app.ts` / `accounts.ts`), and canonicalize SoD actor comparison (e.g., comparing canonical `userId` / OIDC `sub` in `app.ts`) so a user cannot initiate a run with Bearer (`sub`) and self-approve via browser cookie session (`email`) when `ENFORCE_SEGREGATION_OF_DUTIES=true`.
   - Require `OIDC_TOKEN_ENDPOINT` in `loadOidcBrowserConfigFromEnv` (`server.ts`) and `/api/v1/auth/status` (`app.ts`) before reporting `oidc.browserConfigured: true`.
3. **Maintainer RBAC Restoration & Spec PR Complete Actor (`apps/control-plane/src/app.ts`)**:
   - Update `isReviewerMutationRoute` authorization to accept `operator` OR `approver` (or `org_admin`) while keeping `/approve` and `/reject` strictly gated on `approver`, and include defect comment and attachment routes in `isReviewerMutationRoute`.
   - Replace `resolveActor(request)` at `spec_pr_published` inside `POST /api/v1/worker/complete` with `'control-plane-publisher'`.
4. **Comprehensive Unit Tests (`apps/control-plane/src/oidc-browser.test.ts`, `apps/control-plane/src/collaboration-routes.test.ts`, `apps/control-plane/src/app.test.ts`)**:
   - Add tests in `oidc-browser.test.ts` covering PKCE cookie binding rejection/success, `email_verified` enforcement, issuer-scoped identity, `/api/v1/auth/me` returning `user`/`membership`/`authMethod`, dual-role `operator`+`approver` retention, Bearer-vs-session SoD block, and `browserConfigured` requiring `tokenEndpoint`.
   - Add tests in `collaboration-routes.test.ts` verifying `maintainer` (`operator`) succeeds on comments/clarifications/defect mutations/attachments while `/approve` & `/reject` still require `approver`.
   - Add a test in `app.test.ts` verifying `/api/v1/worker/complete` with `spec_pr_published` succeeds without HTTP 500 under `AUTH_MODE=oidc`/`local`.

## Target Paths
- `packages/db/migrations/0010_v031_hardening.sql`
- `packages/db/src/schema.test.ts`
- `apps/control-plane/src/server.ts`
- `apps/control-plane/src/auth/accounts.ts`
- `apps/control-plane/src/app.ts`
- `apps/control-plane/src/app.test.ts`
- `apps/control-plane/src/oidc-browser.test.ts`
- `apps/control-plane/src/collaboration-routes.test.ts`

## Verification
- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/db test`
- `pnpm --filter @aidevos-open/control-plane test`

## Acceptance Criteria
- [ ] `0010_v031_hardening.sql` defines composite `FOREIGN KEY (org_id, spec_run_id) REFERENCES runs(org_id, id) ON DELETE SET NULL` (valid on live PostgreSQL 16) and `packages/db/src/schema.test.ts` asserts it.
- [ ] OIDC PKCE callback enforces `aidevos_oidc_binding` `HttpOnly SameSite=Lax` cookie digest, requires `email_verified === true` before linking existing users by email, keys identities by `oidcConfig.issuer`, returns `user`/`membership`/`authMethod` from `GET /api/v1/auth/me` in `oidc` mode, retains `approver` for dual-role users, blocks Bearer-vs-session SoD self-approval, and requires `tokenEndpoint` for `oidc.browserConfigured`.
- [ ] Maintainers (`operator`) succeed on collaboration mutations (including defect comments and attachments) while `/approve` and `/reject` remain strictly `approver`-gated; `/api/v1/worker/complete` uses `'control-plane-publisher'` on `spec_pr_published`.
- [ ] All declared test files (`schema.test.ts`, `oidc-browser.test.ts`, `collaboration-routes.test.ts`, `app.test.ts`) are updated and `pnpm build`, `pnpm typecheck`, `pnpm --filter @aidevos-open/db test`, and `pnpm --filter @aidevos-open/control-plane test` all pass cleanly.

## Security & Architecture Invariants
- Fail-closed OIDC auth posture: zero unverified-email takeover, zero cross-browser Login CSRF, zero SoD bypass across auth methods, zero dev fallback in `AUTH_MODE=oidc`.
