# Tasks for Change 075b1b

- [ ] 1. Add `browserBindingHash` verification and `emailVerified === true` account-linking guard to `apps/control-plane/src/auth/accounts.ts`, and require `OIDC_TOKEN_ENDPOINT` in `apps/control-plane/src/server.ts`.
- [ ] 2. Bind `/api/v1/auth/oidc/login` + `/callback` to `aidevos_oidc_binding` cookie, pass `provider: oidcConfig.issuer`, preserve dual-role `approver` on sessions, enforce canonical SoD across Bearer and session auth, require `tokenEndpoint` for `browserConfigured`, and wire PG `TokenBudgetTracker` + `enqueueSpecAuthoringRun` budget check in `apps/control-plane/src/app.ts`.
- [ ] 3. Update and expand `apps/control-plane/src/oidc-browser.test.ts` covering all OIDC security, dual-role, SoD, and `browserConfigured` invariants, then run `pnpm build`, `pnpm typecheck`, and `pnpm --filter @aidevos-open/control-plane test`.
