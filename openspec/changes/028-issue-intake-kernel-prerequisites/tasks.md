# Tasks: 028 Issue Intake Kernel Prerequisites & Security Hardening

- [ ] Extend `SopNodeSchema` (`role`, `skipHydrate`) and `SandboxStartInput` (`readOnlyWorkspace`) in `packages/contracts/src/index.ts`
- [ ] Fix `PgOrchestrationRepository.completeTaskFenced` in `packages/db/src/orchestration-repo.ts` to reset only downstream reachable tasks on `failure_loop` and fail fast on `policy_denied`
- [ ] Harden `packages/forge/src/index.ts`: header-based webhook routing (`x-github-event`, `object_kind`, `x-gitea-event`), deterministic fallback delivery keys, `'DELETE'` HTTP method, and Gitea `Draft:` title prefix
- [ ] Harden `apps/control-plane/src/app.ts` and `orchestrator-store.ts`: durable webhook deduplication via `audit_events`, default-branch `push` fence for `SpecSyncService`, `(project_id, external_id)` `review_merged` lookup, and role-scoped `verificationCommands` override
- [ ] Decouple `readOnlyWorkspace` in `DockerSandboxProvider` / `KubernetesJobSandboxProvider`, add `git diff --raw -z` tree-mode checks in `packages/sandbox/src/diff-policy.ts`, and fix `cross_review` gateway env wiring in `apps/worker/src/index.ts`
- [ ] Add trusted `verificationCommands` allowlist validation in `packages/openspec/src/index.ts` and fix `issue-compiler.ts` `changeKey` + H3 `### Scenario:` output
- [ ] Add unit & integration tests covering all 6 prerequisite fixes and verify with `pnpm build`, `pnpm typecheck`, and `pnpm test`
