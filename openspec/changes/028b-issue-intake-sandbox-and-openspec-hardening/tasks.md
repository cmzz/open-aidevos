# Tasks: 028b Issue Intake Sandbox, Worker & OpenSpec Hardening

- [ ] Decouple `readOnlyWorkspace` `:ro` mount logic in `packages/sandbox/src/docker-provider.ts` and `packages/sandbox/src/k8s-provider.ts`
- [ ] Add `parseGitRawDiffZ` and tree-mode / rename-path policy enforcement in `packages/sandbox/src/diff-policy.ts` with unit tests
- [ ] Fix `cross_review` gateway env, sentinel env, `wireApi`, and `containerized: true` propagation in `apps/worker/src/index.ts`
- [ ] Add `validateVerificationCommands` in `packages/openspec/src/index.ts` and fix `changeKey` slug length + H3 `### Scenario:` output in `packages/openspec/src/issue-compiler.ts` with tests
- [ ] Verify with `pnpm build`, `pnpm typecheck`, and `pnpm test`
