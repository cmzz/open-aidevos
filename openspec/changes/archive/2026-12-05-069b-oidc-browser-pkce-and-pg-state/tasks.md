# Tasks for Change 069b

- [ ] 1. Create `packages/db/migrations/0009_oidc_pkce_states.sql` for `oidc_pkce_states` and update `packages/db/src/schema.test.ts` for the 9th migration and 32 domain tables.
- [ ] 2. Add `OidcStateStorage`, `PostgresOidcStateStore`, `createOidcStateStorage`, and `AccountRepository.provisionOidcUser` (in-memory & Postgres implementations linking `user_identities` + `org_memberships` without storing OIDC tokens) in `apps/control-plane/src/auth/accounts.ts`.
- [ ] 3. Implement Authorization Code + PKCE token exchange, `verifyOidcBearerTokenAsync` ID token verification, HttpOnly session issuance, and safe relative redirect in `GET /api/v1/auth/oidc/callback` inside `apps/control-plane/src/app.ts`.
- [ ] 4. Wire `OIDC_CLIENT_ID`, `OIDC_REDIRECT_URI`, `OIDC_AUTHORIZATION_ENDPOINT`, `OIDC_TOKEN_ENDPOINT`, `OIDC_CLIENT_SECRET`, `OIDC_SCOPES`, and `OIDC_POST_LOGIN_REDIRECT_URL` in `apps/control-plane/src/server.ts`.
- [ ] 5. Add unit and integration tests in `apps/control-plane/src/auth/accounts.test.ts` and `apps/control-plane/src/oidc-browser.test.ts` covering the full PKCE login/callback flow, state replay rejection, invalid JWT / missing `org_id` fail-closed `401`, and open-redirect prevention.
- [ ] 6. Verify with `pnpm build`, `pnpm typecheck`, `pnpm --filter @aidevos-open/db test`, and `pnpm --filter @aidevos-open/control-plane test`.
