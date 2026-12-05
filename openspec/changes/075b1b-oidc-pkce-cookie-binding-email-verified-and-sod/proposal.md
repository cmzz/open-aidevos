# Change 075b1b: OIDC PKCE Browser Cookie Binding, Email Verification, Dual-Role SoD & PG Token Budget Wiring

## Context & Problem Statement
Carbon Review of `v0.3.0` (`d711e14..ad569ec`) identified critical OIDC browser security, SoD, and multi-replica token budget wiring defects:
1. **OIDC PKCE Login CSRF (`apps/control-plane/src/app.ts`, `apps/control-plane/src/auth/accounts.ts`)**: `GET /api/v1/auth/oidc/login` stores a PKCE state without binding it to the initiating browser, allowing cross-browser callback replay.
2. **Unverified Email Account Takeover & Cross-Issuer Collision (`apps/control-plane/src/app.ts`, `apps/control-plane/src/auth/accounts.ts`)**: `provisionOidcUser` links to an existing global `users` row by `email` without requiring `email_verified === true` and hardcodes `provider: 'oidc'` instead of `oidcConfig.issuer`.
3. **Dual-Role `approver` Loss & Bearer-vs-Session SoD Bypass (`apps/control-plane/src/app.ts`, `apps/control-plane/src/auth/accounts.ts`)**: Users holding both `operator` and `approver` claims lose `approver` through `selectHighestEnterpriseRole`, and Segregation of Duties (`ENFORCE_SEGREGATION_OF_DUTIES=true`) can be bypassed because Bearer uses `sub` while cookie session uses `email`.
4. **Incomplete `oidc.browserConfigured` Check (`apps/control-plane/src/server.ts`, `apps/control-plane/src/app.ts`)**: Reports `browserConfigured: true` even when `OIDC_TOKEN_ENDPOINT` is missing.
5. **Control-Plane PG `TokenBudgetTracker` Wiring (`apps/control-plane/src/app.ts`)**: `new TokenBudgetTracker()` is instantiated without `{ pgPool }`, `resolveDailyTokenBudget` caches stale budgets in process-local `dailyTokenBudgets`, and `enqueueSpecAuthoringRun` skips budget admission checks.

## Proposed Changes
1. **OIDC PKCE Browser Cookie Binding, `email_verified`, Issuer Scoping & Dual-Role Session (`apps/control-plane/src/auth/accounts.ts`, `apps/control-plane/src/server.ts`, `apps/control-plane/src/app.ts`)**:
   - Extend `OidcPkceStateRecord` and `OidcStateStorage` (`InMemoryOidcStateStore` + `PostgresOidcStateStore`) with `browserBindingHash?: string | null`; use the `browser_binding_hash` column on `oidc_pkce_states` (added in `0010_v031_hardening.sql`) for `INSERT` and atomic `DELETE ... WHERE state = $1 AND expires_at > now() AND (browser_binding_hash IS NULL OR browser_binding_hash = $2)` in `consumeOidcState(state, browserBindingHash)` (never pack the binding hash into `code_verifier`).
   - In `GET /api/v1/auth/oidc/login`, generate a random 32-byte hex nonce, set `aidevos_oidc_binding=<nonce>; HttpOnly; SameSite=Lax; Path=/api/v1/auth/oidc/callback` (plus `Secure` when HTTPS), and save `sha256(nonce)` as `browserBindingHash`. On callback, require the cookie, verify its SHA-256 digest atomically during `consumeOidcState`, and clear the binding cookie.
   - In `readOidcProfileClaims` (`app.ts`) and `provisionOidcUser` (`accounts.ts`), pass `provider: oidcConfig.issuer` and `emailVerified`; if an existing `users` row matches `email` without an existing `(provider, subject)` identity link, reject fail-closed (`403 oidc_email_unverified`) unless `emailVerified === true`.
   - Preserve `approver` role alongside `operator` on OIDC browser sessions (e.g., store granted OIDC enterprise roles in-memory/session metadata or derive `['operator', 'approver']` when both claims were granted) and normalize SoD identity comparison (`resolveSoDIdentity` mapping to canonical OIDC `sub` or linked identity subject) so a user initiating a run via OIDC Bearer (`sub`) cannot self-approve via OIDC cookie session (`email`) under `ENFORCE_SEGREGATION_OF_DUTIES=true`.
   - Require `OIDC_TOKEN_ENDPOINT` in `loadOidcBrowserConfigFromEnv` (`server.ts`) and `/api/v1/auth/status` (`app.ts`) before reporting `oidc.browserConfigured: true`.
2. **PG-Backed `TokenBudgetTracker` & Delivery Plan Hook Wiring (`apps/control-plane/src/app.ts`)**:
   - Construct `new TokenBudgetTracker({ pgPool })`; use `await tokenBudgetTracker.recordUsageDurable(...)`, `await tokenBudgetTracker.getDailyUsageDurable(...)`, and `await tokenBudgetTracker.checkBudgetDurable(...)`.
   - In `resolveDailyTokenBudget(orgId)`, when `pgPool` is present, read directly from `org_settings` (supporting both nested `settings->'engineeringCapacityPolicy'->>'dailyTokenBudget'` and legacy flat `settings->>'dailyTokenBudget'`) rather than returning stale `dailyTokenBudgets` map entries.
   - Enforce `checkBudgetDurable` inside `enqueueSpecAuthoringRun` (returning HTTP `429` when budget is exceeded) alongside batch dispatch.
   - Pass `resolveActor` into `registerDeliveryPlanRoutes`, pass `specId`/`implRunId` from `executeSpecMergeHandoff` into `deliveryPlanOrchestrator.handleRunLifecycleEvent` (`kind: 'spec_pr_merged'`), and notify `deliveryPlanOrchestrator.handleRunLifecycleEvent({ orgId: body.orgId, runId: body.runId, kind: 'failed', actor: 'control-plane-worker' })` when `/api/v1/worker/complete` transitions `eventRunState === 'failed'`.
3. **Unit Tests (`apps/control-plane/src/oidc-browser.test.ts`, `apps/control-plane/src/auth/accounts.test.ts`)**:
   - Update existing PKCE callback tests in BOTH `apps/control-plane/src/oidc-browser.test.ts` and `apps/control-plane/src/auth/accounts.test.ts` to forward the `aidevos_oidc_binding` cookie returned by `/api/v1/auth/oidc/login`.
   - Add tests verifying: missing/mismatched binding cookie rejected (`400`/`403`), unverified email cannot link to existing account (`403`), issuer-scoped provider (`oidcConfig.issuer`), dual-role `['operator', 'approver']` retains `approver`, Bearer-vs-session SoD self-approval blocked (`403`), and `oidc.browserConfigured` is `false` when `tokenEndpoint` is omitted.

## Target Paths
- `apps/control-plane/src/server.ts`
- `apps/control-plane/src/auth/accounts.ts`
- `apps/control-plane/src/auth/accounts.test.ts`
- `apps/control-plane/src/app.ts`
- `apps/control-plane/src/oidc-browser.test.ts`

## Verification
- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/control-plane test`

## Acceptance Criteria
- [ ] OIDC PKCE callback rejects missing or mismatched `aidevos_oidc_binding` `HttpOnly SameSite=Lax` cookies, requires `email_verified === true` before linking existing users by email, and keys identities by `oidcConfig.issuer`.
- [ ] Dual-role OIDC users (`operator` + `approver`) retain `approver` on browser sessions, Bearer-vs-session SoD self-approval is blocked under `ENFORCE_SEGREGATION_OF_DUTIES=true`, and `oidc.browserConfigured` requires `tokenEndpoint`.
- [ ] `apps/control-plane/src/app.ts` wires `new TokenBudgetTracker({ pgPool })`, reads `dailyTokenBudget` directly from PG when `pgPool` is configured, and checks budget in `enqueueSpecAuthoringRun`.
- [ ] `pnpm build`, `pnpm typecheck`, and `pnpm --filter @aidevos-open/control-plane test` all pass cleanly.

## Security & Architecture Invariants
- Fail-closed OIDC auth posture: zero unverified-email account takeover, zero cross-browser PKCE Login CSRF, zero SoD bypass across auth methods, zero dev fallback in `AUTH_MODE=oidc`.
