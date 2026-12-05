# Change 075b1: OIDC PKCE Browser Binding & Security, Maintainer RBAC, Worker Actor & PG Rework Fix

## Context & Problem Statement
Dual-engine Carbon Review of `v0.3.0` (`d711e14..ad569ec`) plus live PostgreSQL self-bootstrapping identified critical authentication, RBAC, and PostgreSQL rework defects:
1. **Live PostgreSQL `rework_loop` Crash (`packages/db/src/orchestration-repo.ts:831-833`)**: `SET source_ref = regexp_replace(source_ref, '/g[0-9]+$', '/g' || $3::text), generation = $3` causes PostgreSQL to infer `$3` as `text`, failing every automatic verification/review rework with `ERROR 42804: column "generation" is of type integer but expression is of type text`.
2. **Maintainer RBAC Regression (`apps/control-plane/src/app.ts:1388,1422`)**: `isReviewerMutationRoute` requires exact `approver`, locking out `maintainer` (`operator`) users from comments, clarifications, defect mutations, and snapshot confirmation, while missing defect attachment and comment endpoints.
3. **Spec PR Complete 500 under `AUTH_MODE=oidc`/`local` (`apps/control-plane/src/app.ts:3911-3924`)**: Calling `resolveActor(request)` inside `WORKER_AUTH_TOKEN`-authenticated `/api/v1/worker/complete` throws `Missing verified account identity`.
4. **OIDC Browser PKCE Security & Session Defects (`apps/control-plane/src/app.ts`, `apps/control-plane/src/server.ts`, `apps/control-plane/src/auth/accounts.ts`, `apps/control-plane/src/auth/oidc.ts`)**:
   - Unverified email account takeover: links existing global user by `email` without requiring `email_verified === true`, and hardcodes `provider: 'oidc'` instead of `oidcConfig.issuer`.
   - Cross-browser PKCE Login CSRF: PKCE `state` is consumed by query parameter alone without binding to an `HttpOnly`, `SameSite=Lax` browser cookie nonce digest.
   - `GET /api/v1/auth/me` short-circuits in `AUTH_MODE=oidc`, omitting `user`, `membership`, and `authMethod`.
   - Dual-role `['operator', 'approver']` collapses to `maintainer` -> `['operator']`, stripping `approver`; Bearer uses `sub` while cookie session uses `email`, allowing Segregation of Duties (`ENFORCE_SEGREGATION_OF_DUTIES=true`) self-approval bypass.
   - `oidc.browserConfigured` reports `true` even when `OIDC_TOKEN_ENDPOINT` is missing.

## Proposed Changes
1. **PG Rework SQL Fix & Migration `0010_v031_hardening.sql` (`packages/db/migrations/0010_v031_hardening.sql`, `packages/db/src/orchestration-repo.ts`, `packages/db/src/schema.test.ts`)**:
   - Fix `packages/db/src/orchestration-repo.ts:831-839` to cast `generation = $3::int` and `regexp_replace(source_ref, '/g[0-9]+$', '/g' || ($3::int)::text)`.
   - Add `packages/db/migrations/0010_v031_hardening.sql`:
     - `ALTER TABLE oidc_pkce_states ADD COLUMN IF NOT EXISTS browser_binding_hash text;`
     - `ALTER TABLE delivery_plan_items ADD COLUMN IF NOT EXISTS spec_run_id uuid REFERENCES runs(id) ON DELETE SET NULL, ADD COLUMN IF NOT EXISTS published_head_sha text, ADD COLUMN IF NOT EXISTS published_review_url text;`
     - `ALTER TABLE delivery_plans ALTER COLUMN initiated_by_user_id DROP NOT NULL;` and `ALTER TABLE delivery_plans ADD COLUMN IF NOT EXISTS initiated_by_subject text;`
     - Create `daily_token_usage (org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE, usage_day date NOT NULL, tokens_used bigint NOT NULL DEFAULT 0, updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (org_id, usage_day))` with `ENABLE ROW LEVEL SECURITY`, `FORCE ROW LEVEL SECURITY`, and org isolation policy matching `0001`–`0009`.
   - Update `packages/db/src/schema.test.ts` to assert 33 domain tables and `0010_v031_hardening.sql` (`FORCE ROW LEVEL SECURITY` on `daily_token_usage`).
2. **OIDC PKCE Cookie Binding, `email_verified`, `issuer`, `/auth/me`, Dual-Role & SoD (`apps/control-plane/src/server.ts`, `apps/control-plane/src/auth/accounts.ts`, `apps/control-plane/src/auth/oidc.ts`, `apps/control-plane/src/app.ts`, `apps/control-plane/src/oidc-browser.test.ts`)**:
   - Bind PKCE `state` on `GET /api/v1/auth/oidc/login` to a random cookie (`aidevos_oidc_binding`, `HttpOnly; SameSite=Lax; Path=/api/v1/auth/oidc/callback`, plus `Secure` when HTTPS) storing `sha256(nonce)` in `oidc_pkce_states.browser_binding_hash`; atomically verify and consume state on callback only when the cookie digest matches, and clear the binding cookie.
   - Require `email_verified === true` before linking an OIDC identity to an existing user by email; pass `provider: oidcConfig.issuer` to `provisionOidcUser`.
   - Remove the early `if (authMode === 'oidc')` short-circuit in `GET /api/v1/auth/me` so authenticated OIDC sessions return `{ authMode, identity, authMethod, user, membership }`.
   - Preserve `approver` capability when an OIDC user holds both `operator` and `approver` claims (e.g. store/carry granted enterprise roles on session/identity so dual-role users keep both `operator` and `approver` permissions), and normalize SoD identity comparison (`resolveCanonicalSoDActor` using user ID / canonical `sub` / verified OIDC subject) so Bearer and browser sessions for the same user cannot self-approve under `ENFORCE_SEGREGATION_OF_DUTIES=true`.
   - Require `OIDC_TOKEN_ENDPOINT` in `loadOidcBrowserConfigFromEnv` (`server.ts`) and `/api/v1/auth/status` (`app.ts`) before reporting `oidc.browserConfigured: true`.
3. **Maintainer RBAC Restoration & Spec PR Complete Actor (`apps/control-plane/src/app.ts`, `apps/control-plane/src/app.test.ts`, `apps/control-plane/src/collaboration-routes.test.ts`)**:
   - Update `isReviewerMutationRoute` authorization in `app.ts` to permit `operator` OR `approver` (or `org_admin`) while keeping `/approve` and `/reject` strictly gated on `approver`, and include defect comment and attachment mutation routes in `isReviewerMutationRoute`.
   - Replace `resolveActor(request)` at `spec_pr_published` inside `POST /api/v1/worker/complete` with `'control-plane-publisher'`.

## Target Paths
- `packages/db/migrations/0010_v031_hardening.sql`
- `packages/db/src/orchestration-repo.ts`
- `packages/db/src/schema.test.ts`
- `apps/control-plane/src/server.ts`
- `apps/control-plane/src/auth/accounts.ts`
- `apps/control-plane/src/auth/oidc.ts`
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
- [ ] `packages/db/src/orchestration-repo.ts` casts `$3::int` in `rework_loop` so PostgreSQL never fails with `42804`, and `0010_v031_hardening.sql` adds `browser_binding_hash`, delivery-plan lifecycle columns, nullable `initiated_by_user_id`, and FORCE-RLS `daily_token_usage`.
- [ ] OIDC PKCE callback rejects missing or mismatched `aidevos_oidc_binding` cookies, requires `email_verified === true` before linking existing users by email, keys identities by `oidcConfig.issuer`, returns `user`/`membership`/`authMethod` from `GET /api/v1/auth/me` in `oidc` mode, preserves `approver` for dual-role users, blocks Bearer-vs-session SoD self-approval, and requires `tokenEndpoint` for `oidc.browserConfigured`.
- [ ] Maintainers (`operator`) succeed on collaboration mutations (comments, clarifications, defect mutations/comments/attachments, snapshot confirmation) while `/approve` and `/reject` strictly require `approver`; `/api/v1/worker/complete` never calls `resolveActor(request)` on `spec_pr_published`.
- [ ] `pnpm build`, `pnpm typecheck`, `pnpm --filter @aidevos-open/db test`, and `pnpm --filter @aidevos-open/control-plane test` all pass cleanly.

## Security & Architecture Invariants
- Fail-closed OIDC auth posture: zero unverified-email takeover, zero cross-browser Login CSRF, zero SoD bypass across auth methods, zero dev fallback in `AUTH_MODE=oidc`.
- Multi-tenant `FORCE ROW LEVEL SECURITY` enforced on `daily_token_usage`.
