# Proposal: 056a-db-and-api-account-auth-pat-rbac

## Summary
Implement the enterprise account, session, Personal Access Token (PAT), organization membership RBAC, and settings persistence foundation across `@aidevos-open/db` and `apps/control-plane`, supporting a production-grade 3-mode auth ladder (`dev` / `local` / `oidc`) while strictly preserving all `AGENTS.md` security invariants.

## Motivation
Currently, `aidevos-open` only supports `AUTH_MODE=dev` (unauthenticated default org) and `AUTH_MODE=oidc` (manual JWT bearer token paste). Real teams need a clean self-hosted onboarding path (`AUTH_MODE=local` with one-time admin bootstrap, scrypt password hashing, HttpOnly session cookies, and org RBAC), Personal Access Tokens (`aid_pat_...`) for CLI/CI automation, browser-based OIDC Authorization Code + PKCE login endpoints, and Postgres tables for org settings and issue tracker connections.

## Security & Architecture Guardrails (Mandatory)
1. **Zero Commercialization**: Zero billing, pricing, payment, or commercial reservation tables or fields.
2. **Fail-Closed `AUTH_MODE=oidc`**: In `AUTH_MODE=oidc`, NEVER fall back to `x-org-id`, `x-tenant-id`, `DEFAULT_ORG_ID`, or hardcoded `founder`/dev roles. OIDC Bearer JWT verification and RBAC enforcement MUST remain strictly fail-closed.
3. **Production `dev` Guard**: When `NODE_ENV=production` and `authMode === 'dev'` (unless explicitly overridden via `allowInsecureDevInProd: true` in tests), `buildControlPlaneApp` MUST throw an error fail-closed so unauthenticated dev mode can never accidentally boot in production.
4. **Zero-Secret Persistence**: `tracker_connections` stores `secret_ref` (e.g., `env://JIRA_API_TOKEN` or Vault URI), NEVER raw secrets. Passwords are stored exclusively as salted `scrypt` digests (`scrypt$<salt>$<hash>`). Session tokens and PATs (`aid_pat_...`) are stored exclusively as SHA-256 digests (`token_hash`); plaintext PATs are returned ONLY once on creation.
5. **FORCE RLS**: All new org-scoped tables (`org_memberships`, `api_tokens`, `org_settings`, `tracker_connections`) MUST enable `ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY` with `org_id = NULLIF(current_setting('app.org_id', true), '')::uuid` policies.
6. **Backward Compatibility**: All existing `AUTH_MODE=dev` and `AUTH_MODE=oidc` unit/integration tests and APIs MUST continue to pass without breaking existing response fields on `GET /api/v1/auth/me`.

## Scope & Target Paths
- `packages/db/migrations/0004_accounts_and_settings.sql` — Add 7 tables (`users`, `user_identities`, `org_memberships`, `sessions`, `api_tokens`, `org_settings`, `tracker_connections`) with indexes and `ENABLE`/`FORCE ROW LEVEL SECURITY` policies on all 4 org-scoped tables.
- `packages/db/src/schema.test.ts` — Update migration list assertion to include `0004_accounts_and_settings.sql`, update expected domain table list (20 tables total, zero billing tables), and assert `FORCE ROW LEVEL SECURITY` and org isolation policies on `org_memberships`, `api_tokens`, `org_settings`, and `tracker_connections`.
- `scripts/verify-live-infra.mjs` — Update migration assertion to expect all 4 migrations (`0001_initial`, `0002_runtime_hardening`, `0003_issue_intake`, `0004_accounts_and_settings`) and add live PostgreSQL 16 `NOBYPASSRLS` cross-org RLS isolation verification for `org_memberships` and `api_tokens`.
- `apps/control-plane/src/auth/accounts.ts` — Implement pure Node `node:crypto` primitives and dual-backend (PostgreSQL + in-memory fallback) account/session/PAT/RBAC store:
  - Password hashing & constant-time verification (`hashPassword`, `verifyPassword` using `crypto.scryptSync` + 16-byte random salt).
  - PAT generation & hashing (`generatePersonalAccessToken` with `aid_pat_` prefix + 32 random hex chars, `hashSecretToken` via SHA-256).
  - Session cookie parsing & `Set-Cookie` serialization (`aidevos_session=...; Path=/; HttpOnly; SameSite=Lax`, adding `; Secure` when requested/HTTPS).
  - OIDC PKCE helper (`createPkceChallenge`, signed/bounded state map for `/api/v1/auth/oidc/login` and `/callback`).
  - Role mapping between org membership roles (`owner`, `maintainer`, `reviewer`, `viewer`) and `EnterpriseRole` (`org_admin`, `operator`, `approver`, `viewer`).
  - Account repository methods for setup bootstrap, local login, session lookup/revocation, org switching, PAT list/create/authenticate/revoke, and org member list/invite-or-add/update-role/remove (with last-owner protection).
- `apps/control-plane/src/app.ts` — Extend `ControlPlaneOptions` (`authMode?: 'oidc' | 'local' | 'dev'`, `allowInsecureDevInProd?: boolean`, `oidcBrowserConfig?: { authorizeUrl: string; tokenUrl: string; clientId: string; clientSecret?: string; redirectUri: string; scope?: string }`) and wire:
  - Production fail-closed guard refusing `authMode === 'dev'` when `process.env.NODE_ENV === 'production'` unless `allowInsecureDevInProd: true`.
  - Public auth endpoints (exempt from auth hook): `GET /api/v1/auth/status`, `POST /api/v1/auth/setup`, `POST /api/v1/auth/login`, `POST /api/v1/auth/logout`, `GET /api/v1/auth/oidc/login`, `GET /api/v1/auth/oidc/callback`.
  - Auth resolution in `onRequest`:
    - `authMode === 'oidc'`: Verify OIDC Bearer JWT (existing behavior, fail-closed) OR verify a valid `aid_pat_...` PAT mapped to a real `org_id` + `user_id` OR a valid OIDC-issued `aidevos_session` cookie (NEVER falling back to `x-org-id`, `DEFAULT_ORG_ID`, or dev roles).
    - `authMode === 'local'`: Verify `aidevos_session` cookie OR `Authorization: Bearer aid_pat_...` PAT; return `401 unauthorized` if missing/invalid/expired/revoked (NEVER falling back to default org or dev actor), and enforce RBAC (`org_admin`/`approver`/`operator`) on mutating routes.
    - `authMode === 'dev'`: If a valid `aidevos_session` cookie or `aid_pat_...` PAT is presented, honor that identity; otherwise keep existing dev fallback for local developer ergonomics.
  - Authenticated account/PAT/member routes:
    - `GET /api/v1/auth/me` (keep existing `subject`, `orgId`, `roles`, `groups`, `authMode` fields, plus optional `userId`, `email`, `displayName`, `organizations`).
    - `POST /api/v1/auth/switch-org` (requires membership in target `orgId`, updates session `activeOrgId`).
    - `GET /api/v1/auth/tokens`, `POST /api/v1/auth/tokens`, `DELETE /api/v1/auth/tokens/:id` (returns plaintext `token` once on create; never leaks `tokenHash` or raw token on list).
    - `GET /api/v1/org/members`, `POST /api/v1/org/members`, `PATCH /api/v1/org/members/:userId`, `DELETE /api/v1/org/members/:userId` (gated to `org_admin` / `owner` on mutations; prevents removing or demoting the last `owner` of an org).
- `apps/control-plane/src/auth/accounts.test.ts` — Comprehensive Vitest tests covering:
  - Password hashing & verification + PAT format/hash/once-only reveal.
  - `AUTH_MODE=local`: `/api/v1/auth/status` (`needsSetup: true`), `/api/v1/auth/setup` creating first owner + setting `HttpOnly` cookie, second setup returning `409`, `/api/v1/auth/login` + `/api/v1/auth/me`, unauthenticated request returning `401`, `/api/v1/auth/logout` revoking session.
  - PAT lifecycle: create PAT (`aid_pat_...`), authenticate `/api/v1/runs` with `Authorization: Bearer aid_pat_...`, revoke PAT, verify revoked PAT returns `401`.
  - Org RBAC & members: owner adds reviewer/viewer/maintainer, viewer blocked (`403`) on mutating routes, reviewer can approve/reject, last-owner removal/demotion rejected (`409`).
  - `AUTH_MODE=oidc`: still strictly fail-closed with zero default org or header fallback; `/api/v1/auth/oidc/login` returns PKCE redirect when configured or `501` when unconfigured.
  - Production guard: `NODE_ENV=production` + `authMode: 'dev'` throws fail-closed.

## Acceptance Criteria
1. `0004_accounts_and_settings.sql` creates `users`, `user_identities`, `org_memberships`, `sessions`, `api_tokens`, `org_settings`, and `tracker_connections` with `FORCE ROW LEVEL SECURITY` on all 4 org-scoped tables and zero billing/commercial tables.
2. `packages/db/src/schema.test.ts` and `scripts/verify-live-infra.mjs` validate all 4 migrations and `NOBYPASSRLS` isolation on `org_memberships` and `api_tokens`.
3. `AUTH_MODE=local` supports one-time `/api/v1/auth/setup`, `/api/v1/auth/login`, `/api/v1/auth/logout`, `HttpOnly; SameSite=Lax` session cookies, org switching, PAT CRUD (`aid_pat_...`), and org member RBAC with last-owner protection.
4. `AUTH_MODE=oidc` preserves fail-closed zero-fallback behavior and exposes PKCE `/api/v1/auth/oidc/login` and `/api/v1/auth/oidc/callback` routes.
5. `NODE_ENV=production` refuses `authMode === 'dev'` fail-closed.
6. All workspace builds, typechecks, and tests pass cleanly.
