# Tasks for Change 075b1

- [ ] 1. Fix PostgreSQL `$3::int` parameter typing in `packages/db/src/orchestration-repo.ts`, create `packages/db/migrations/0010_v031_hardening.sql` (with FORCE RLS on `daily_token_usage`), and update `packages/db/src/schema.test.ts`.
- [ ] 2. Implement OIDC PKCE `HttpOnly SameSite=Lax` cookie binding, `email_verified === true` check, `provider: oidcConfig.issuer`, complete `/api/v1/auth/me` payload in `oidc` mode, dual-role `approver` retention, canonical SoD identity, and `tokenEndpoint` check across `server.ts`, `auth/accounts.ts`, `auth/oidc.ts`, and `app.ts`.
- [ ] 3. Restore `maintainer` (`operator`) access on `isReviewerMutationRoute` (including defect comment/attachment routes, keeping `/approve`/`/reject` strict `approver`) and replace `resolveActor(request)` with `'control-plane-publisher'` in `/api/v1/worker/complete` (`spec_pr_published`).
- [ ] 4. Add/update unit tests in `oidc-browser.test.ts`, `collaboration-routes.test.ts`, and `app.test.ts`, and verify with `pnpm build`, `pnpm typecheck`, `pnpm --filter @aidevos-open/db test`, and `pnpm --filter @aidevos-open/control-plane test`.
