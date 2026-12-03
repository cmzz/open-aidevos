# Tasks: 056a-db-and-api-account-auth-pat-rbac

## Implementation Tasks
- [ ] Create `packages/db/migrations/0004_accounts_and_settings.sql` defining `users`, `user_identities`, `org_memberships`, `sessions`, `api_tokens`, `org_settings`, and `tracker_connections` with `ENABLE ROW LEVEL SECURITY`, `FORCE ROW LEVEL SECURITY`, and org isolation policies on `org_memberships`, `api_tokens`, `org_settings`, and `tracker_connections`.
- [ ] Update `packages/db/src/schema.test.ts` to assert all 4 migration files, all 20 domain tables (zero billing tables), and `FORCE ROW LEVEL SECURITY` policies for the new org-scoped tables.
- [ ] Update `scripts/verify-live-infra.mjs` to assert 4 applied migrations (`0001_initial`, `0002_runtime_hardening`, `0003_issue_intake`, `0004_accounts_and_settings`) and verify live Postgres 16 `NOBYPASSRLS` RLS isolation for `org_memberships` and `api_tokens`.
- [ ] Create `apps/control-plane/src/auth/accounts.ts` implementing salted `scrypt` password hashing, `aid_pat_` PAT generation/SHA-256 hashing, `HttpOnly; SameSite=Lax` session cookie utilities, OIDC PKCE state/challenge helpers, role mapping (`owner`/`maintainer`/`reviewer`/`viewer` to `EnterpriseRole`), and dual-mode (Postgres + in-memory) account/session/PAT/member persistence.
- [ ] Update `apps/control-plane/src/app.ts` to add `authMode: 'local'` + production `dev`-mode fail-closed guard, wire session cookie and PAT authentication alongside fail-closed OIDC JWT auth, and register `/api/v1/auth/status`, `/api/v1/auth/setup`, `/api/v1/auth/login`, `/api/v1/auth/logout`, `/api/v1/auth/switch-org`, `/api/v1/auth/oidc/login`, `/api/v1/auth/oidc/callback`, `/api/v1/auth/tokens`, and `/api/v1/org/members` endpoints while keeping `GET /api/v1/auth/me` backward compatible.
- [ ] Create `apps/control-plane/src/auth/accounts.test.ts` testing setup bootstrap, local login/logout/session cookies, PAT create/auth/revoke, org member RBAC & last-owner protection, fail-closed `AUTH_MODE=oidc`, OIDC PKCE login redirect, and `NODE_ENV=production` refusing `authMode: 'dev'`.

## Verification
- `pnpm --filter @aidevos-open/db test`
- `pnpm --filter @aidevos-open/control-plane test`
- `pnpm typecheck`
- `pnpm build`
