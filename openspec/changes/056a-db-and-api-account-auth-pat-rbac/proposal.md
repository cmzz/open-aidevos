# Proposal: 056a-db-and-api-account-auth-pat-rbac

## Summary
Implement the enterprise account, session, Personal Access Token (PAT), organization membership RBAC, and settings persistence foundation across `@aidevos-open/db` and `apps/control-plane`, supporting a 3-mode auth ladder (`dev` / `local` / `oidc`) while strictly preserving all `AGENTS.md` security invariants.

## Target Paths
- `packages/db/migrations/0004_accounts_and_settings.sql`
- `packages/db/src/schema.test.ts`
- `scripts/verify-live-infra.mjs`
- `apps/control-plane/src/auth/accounts.ts`
- `apps/control-plane/src/auth/accounts.test.ts`
- `apps/control-plane/src/app.ts`

## Security & Architecture Guardrails (Mandatory)
1. **Zero Commercialization**: Zero billing, pricing, payment, or commercial reservation tables or fields.
2. **Fail-Closed `AUTH_MODE=oidc`**: In `AUTH_MODE=oidc`, NEVER fall back to `x-org-id`, `x-tenant-id`, `DEFAULT_ORG_ID`, or hardcoded dev roles. OIDC Bearer JWT verification and RBAC enforcement MUST remain strictly fail-closed.
3. **Production `dev` Guard**: When `NODE_ENV=production` and `authMode === 'dev'` (unless explicitly overridden via `allowInsecureDevInProd: true` in tests), `buildControlPlaneApp` MUST throw an error fail-closed so unauthenticated dev mode cannot boot in production.
4. **Zero-Secret Persistence**: `tracker_connections` stores `secret_ref` (e.g., `env://JIRA_API_TOKEN` or Vault URI), never raw secrets. Passwords are stored exclusively as salted `scrypt` digests. Session tokens and PATs (`aid_pat_...`) are stored exclusively as SHA-256 digests (`token_hash`); plaintext PATs are returned ONLY once on creation.
5. **FORCE RLS**: All new org-scoped tables (`org_memberships`, `api_tokens`, `org_settings`, `tracker_connections`) MUST enable `ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY` with `org_id = NULLIF(current_setting('app.org_id', true), '')::uuid` policies.
6. **Backward Compatibility**: All existing `AUTH_MODE=dev` and `AUTH_MODE=oidc` tests and `GET /api/v1/auth/me` response fields MUST remain intact.

## Design & Requirements
1. **`packages/db/migrations/0004_accounts_and_settings.sql`**:
   - Create 7 tables: `users`, `user_identities`, `org_memberships`, `sessions`, `api_tokens`, `org_settings`, `tracker_connections`.
   - Enable `ROW LEVEL SECURITY`, `FORCE ROW LEVEL SECURITY`, and `org_isolation_*` policies on `org_memberships`, `api_tokens`, `org_settings`, and `tracker_connections`.
2. **`packages/db/src/schema.test.ts` & `scripts/verify-live-infra.mjs`**:
   - Update migration assertions to expect all 4 migrations (`0001_initial`, `0002_runtime_hardening`, `0003_issue_intake`, `0004_accounts_and_settings`) and all 20 domain tables with zero billing tables.
   - Add live PostgreSQL 16 `NOBYPASSRLS` cross-org RLS verification for `org_memberships` and `api_tokens` in `scripts/verify-live-infra.mjs`.
3. **`apps/control-plane/src/auth/accounts.ts`**:
   - Pure Node `node:crypto` primitives: salted `scryptSync` password hashing + `timingSafeEqual` verification, `aid_pat_<32 hex>` PAT generation + SHA-256 hashing, `HttpOnly; SameSite=Lax` cookie parsing/serialization (`aidevos_session`), OIDC PKCE `code_verifier`/`code_challenge` + bounded state store, and role mapping (`owner`/`maintainer`/`reviewer`/`viewer` ↔ `org_admin`/`operator`/`approver`/`viewer`).
   - Dual-backend (PostgreSQL + in-memory) account repository supporting one-time setup, local login, session lookup/revocation, org switching, PAT CRUD + lookup, and org member CRUD with last-owner protection.
4. **`apps/control-plane/src/app.ts`**:
   - Extend `ControlPlaneOptions` with `authMode?: 'oidc' | 'local' | 'dev'`, `allowInsecureDevInProd?: boolean`, and optional `oidcBrowserConfig`.
   - Add public routes: `GET /api/v1/auth/status`, `POST /api/v1/auth/setup`, `POST /api/v1/auth/login`, `POST /api/v1/auth/logout`, `GET /api/v1/auth/oidc/login`, `GET /api/v1/auth/oidc/callback`.
   - Wire `authMode === 'local'` (requires valid `aidevos_session` cookie or `aid_pat_...` PAT, fail-closed 401 otherwise, RBAC enforced on mutations), preserve fail-closed `authMode === 'oidc'` (OIDC JWT, or org-bound PAT/OIDC session with zero default org fallback), and preserve `authMode === 'dev'` ergonomics while honoring explicit cookie/PAT if present.
   - Add authenticated routes: enhanced `GET /api/v1/auth/me`, `POST /api/v1/auth/switch-org`, `GET/POST /api/v1/auth/tokens`, `DELETE /api/v1/auth/tokens/:id`, `GET/POST /api/v1/org/members`, `PATCH/DELETE /api/v1/org/members/:userId`.
5. **`apps/control-plane/src/auth/accounts.test.ts`**:
   - Test password hashing, PAT once-only reveal, `AUTH_MODE=local` setup/login/cookie/logout/409-re-setup, PAT Bearer auth + revocation, org RBAC + last-owner 409 protection, fail-closed `AUTH_MODE=oidc`, OIDC PKCE login redirect/501, and `NODE_ENV=production` refusing `authMode: 'dev'`.

## Acceptance Criteria
1. `0004_accounts_and_settings.sql` adds all 7 tables with `FORCE ROW LEVEL SECURITY` on all 4 org-scoped tables and zero billing tables.
2. `packages/db/src/schema.test.ts` and `scripts/verify-live-infra.mjs` validate all 4 migrations and `NOBYPASSRLS` isolation on `org_memberships` and `api_tokens`.
3. `AUTH_MODE=local` supports one-time `/api/v1/auth/setup`, `/api/v1/auth/login`, `/api/v1/auth/logout`, `HttpOnly; SameSite=Lax` session cookies, org switching, PAT CRUD (`aid_pat_...`), and org member RBAC with last-owner protection.
4. `AUTH_MODE=oidc` preserves fail-closed zero-fallback behavior and exposes PKCE `/api/v1/auth/oidc/login` and `/api/v1/auth/oidc/callback`.
5. `NODE_ENV=production` refuses `authMode === 'dev'` fail-closed.
6. All workspace builds, typechecks, and tests pass cleanly.
