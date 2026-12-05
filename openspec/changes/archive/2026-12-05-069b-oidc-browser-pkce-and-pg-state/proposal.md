# Change 069b: Production OIDC Browser Authorization Code + PKCE Flow & PostgreSQL State Store

## Context & Problem Statement
Although `AUTH_MODE=oidc` supports Bearer JWT verification (`RS256`/`HS256` + JWKS), the browser SSO login flow is incomplete for external production deployments:
1. `GET /api/v1/auth/oidc/callback` in `apps/control-plane/src/app.ts` unconditionally returns `501 oidc_token_exchange_not_implemented` even after validating `state` and `code`.
2. `OidcStateStore` is purely process-local in-memory, so multi-replica or restarting control planes drop PKCE `state` / `code_verifier` entries mid-login.
3. `apps/control-plane/src/server.ts` never wires `OIDC_CLIENT_ID`, `OIDC_AUTHORIZATION_ENDPOINT`, `OIDC_TOKEN_ENDPOINT`, `OIDC_REDIRECT_URI`, or `OIDC_CLIENT_SECRET` into `buildControlPlaneApp({ oidcBrowserConfig })`, making browser OIDC login unreachable in deployed containers.

## Proposed Changes
1. **PostgreSQL PKCE State Migration (`packages/db/migrations/0009_oidc_pkce_states.sql`, `packages/db/src/schema.test.ts`)**:
   - Add migration `0009_oidc_pkce_states.sql` creating `oidc_pkce_states (state text PRIMARY KEY, code_verifier text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL)` with an index on `expires_at` and no plaintext tokens/credentials.
   - Update `packages/db/src/schema.test.ts` to include `0009_oidc_pkce_states.sql` and `oidc_pkce_states` (32 domain tables).
2. **Async / PostgreSQL `OidcStateStore` & OIDC Account Linking (`apps/control-plane/src/auth/accounts.ts`)**:
   - Introduce an `OidcStateStorage` interface (`create(codeVerifier): Promise<OidcStateRecord>`, `consume(state): Promise<OidcStateRecord | null>`) and `PostgresOidcStateStore` using atomic `DELETE FROM oidc_pkce_states WHERE state = $1 AND expires_at > now() RETURNING ...` (with expired-row pruning). Keep existing `OidcStateStore` backwards-compatible for unit tests and add a `createOidcStateStorage(pool?)` helper.
   - Add `provisionOidcUser(input: { provider: string; subject: string; email: string; displayName: string; orgId: string; role: AccountRole })` to `AccountRepository` (both in-memory and PostgreSQL implementations):
     - Ensures the verified org row exists (never falling back to `'default'`), looks up `(provider, subject)` in `user_identities` or email in `users`, links `user_identities` without storing any OIDC tokens, and upserts the user's membership in `org_memberships` for the verified `orgId` with the verified role.
     - Rejects disabled users (`status !== 'active'`) fail-closed.
3. **Complete OIDC PKCE Token Exchange Callback (`apps/control-plane/src/app.ts`)**:
   - Extend `OidcBrowserConfig` with `tokenEndpoint?: string`, `clientSecret?: string`, `postLoginRedirectUrl?: string`, and `fetchImpl?: typeof fetch`.
   - Use `createOidcStateStorage(pgPool)` in `buildControlPlaneApp` so `/api/v1/auth/oidc/login` and `/api/v1/auth/oidc/callback` persist and atomically consume PKCE states in Postgres when `pgPool` is configured (or in-memory otherwise).
   - Implement `GET /api/v1/auth/oidc/callback`:
     - Consume `state` atomically and require non-empty `code` (`400 invalid_oidc_callback` if missing/replayed/expired).
     - Fail closed with `501 oidc_token_exchange_not_configured` if `oidcBrowserConfig.tokenEndpoint` or `oidcConfig` is not configured.
     - Exchange the authorization code via `POST config.tokenEndpoint` (`application/x-www-form-urlencoded`: `grant_type=authorization_code`, `code`, `redirect_uri`, `client_id`, `code_verifier`, plus optional `client_secret`).
     - Fail closed with `401 oidc_token_exchange_failed` if the token endpoint returns non-2xx, invalid JSON, or no `id_token`.
     - Cryptographically verify `id_token` via `verifyOidcBearerTokenAsync(idToken, oidcConfig)` (enforcing `iss`, `aud`, `exp`, `nbf`, `sub`, and `org_id` with zero fallback to `default` org or `x-tenant-id`).
     - Map the highest verified `EnterpriseRole` (`org_admin` -> `owner`, `operator` -> `maintainer`, `approver` -> `reviewer`, `viewer` -> `viewer`), provision/resolve the linked user via `accountRepository.provisionOidcUser(...)`, create an HttpOnly `aidevos_session` cookie (matching `/api/v1/auth/login`), and redirect `302` to `config.postLoginRedirectUrl ?? '/'` (sanitized to relative path `/...` to prevent open redirects).
4. **Server Environment Wiring (`apps/control-plane/src/server.ts`)**:
   - Add `loadOidcBrowserConfigFromEnv()` reading `OIDC_CLIENT_ID`, `OIDC_REDIRECT_URI`, `OIDC_AUTHORIZATION_ENDPOINT`, `OIDC_TOKEN_ENDPOINT`, optional `OIDC_CLIENT_SECRET`, `OIDC_SCOPES` (comma/space-separated), and `OIDC_POST_LOGIN_REDIRECT_URL`, passing `oidcBrowserConfig` into `buildControlPlaneApp(...)`.
5. **Tests (`apps/control-plane/src/auth/accounts.test.ts`, `apps/control-plane/src/oidc-browser.test.ts`)**:
   - Add tests verifying end-to-end `/api/v1/auth/oidc/login` -> S256 PKCE challenge -> `/api/v1/auth/oidc/callback` token exchange with real signed JWT `id_token` -> HttpOnly `Set-Cookie: aidevos_session=...` -> authenticated `GET /api/v1/auth/me` with verified `orgId` and role.
   - Verify fail-closed rejection on state replay (`400`), token endpoint HTTP error (`401`), invalid signature or missing `org_id` (`401`), disabled user (`403`), and open-redirect sanitization.

## Target Paths
- `packages/db/migrations/0009_oidc_pkce_states.sql`
- `packages/db/src/schema.test.ts`
- `apps/control-plane/src/auth/accounts.ts`
- `apps/control-plane/src/auth/accounts.test.ts`
- `apps/control-plane/src/app.ts`
- `apps/control-plane/src/server.ts`
- `apps/control-plane/src/oidc-browser.test.ts`

## Verification
- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/db test`
- `pnpm --filter @aidevos-open/control-plane test`

## Acceptance Criteria
- [ ] `packages/db/migrations/0009_oidc_pkce_states.sql` adds `oidc_pkce_states` and `packages/db/src/schema.test.ts` passes with 32 domain tables.
- [ ] `GET /api/v1/auth/oidc/login` persists PKCE state in Postgres when `pgPool` is configured (or memory otherwise) and redirects with S256 `code_challenge`.
- [ ] `GET /api/v1/auth/oidc/callback` atomically consumes state, exchanges the authorization code with `code_verifier`, cryptographically verifies `id_token` via `verifyOidcBearerTokenAsync`, provisions/links `user_identities` + `org_memberships` for the verified `org_id` (zero `default` org fallback), sets an HttpOnly `aidevos_session` cookie, and redirects safely.
- [ ] Replayed/expired state returns `400`, failed token exchange or invalid/missing `org_id` JWT returns `401`, and unconfigured `tokenEndpoint` fails closed with `501`.
- [ ] `apps/control-plane/src/server.ts` wires `OIDC_CLIENT_ID`, `OIDC_AUTHORIZATION_ENDPOINT`, `OIDC_TOKEN_ENDPOINT`, `OIDC_REDIRECT_URI`, and optional `OIDC_CLIENT_SECRET` into `buildControlPlaneApp`.
- [ ] `pnpm build`, `pnpm typecheck`, `pnpm --filter @aidevos-open/db test`, and `pnpm --filter @aidevos-open/control-plane test` all pass cleanly.

## Security & Architecture Invariants
- Strictly preserves `AGENTS.md` rule #6: in `AUTH_MODE=oidc`, never falls back to `x-tenant-id`, `default` org, or hardcoded roles.
- Never persists raw OIDC access tokens, refresh tokens, or `id_token` strings in PostgreSQL (`user_identities` stores only `(user_id, provider, subject)` and `sessions` stores only SHA-256 session token digests).
- Prevents open redirects by restricting `postLoginRedirectUrl` to relative same-origin paths starting with `/` (and not `//`).
