# Tasks: 068a-rbac-reviewer-fix-and-worker-gateway-routing

- [ ] Update `onRequest` RBAC classification, `resolveRequirementRole`, and `gatewayRoute`/`wireApi` run & batch propagation in `apps/control-plane/src/app.ts`.
- [ ] Add `reviewer`/`approver` RBAC tests for `AUTH_MODE=local` and `AUTH_MODE=oidc` in `apps/control-plane/src/collaboration-routes.test.ts`.
- [ ] Wire `gatewayRoute`, `wireApi`, `LLM_GATEWAY_CA_BUNDLE`, and explicit fail-closed `acp` rejection in `apps/worker/src/index.ts`.
- [ ] Add unit tests for gateway route resolution, CA bundle wiring, and `acp` fail-closed behavior in `apps/worker/src/index.test.ts`.
- [ ] Run `pnpm build`, `pnpm typecheck`, control-plane tests, and worker tests to verify all checks pass.
