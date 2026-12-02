# Tasks: 028a Issue Intake DAG, Forge & Control-Plane Prerequisites

- [ ] Extend `SopNodeSchema` (`role`, `skipHydrate`), `SandboxStartInput` (`readOnlyWorkspace`), and export shared failure-code classification in `packages/contracts/src/index.ts`
- [ ] Fix `PgOrchestrationRepository.completeTaskFenced` in `packages/db/src/orchestration-repo.ts` to reset only downstream reachable tasks from `loopEdge.to_task` and fail fast on `policy_denied` (using contracts helper without adding undeclared workspace imports)
- [ ] Harden `packages/forge/src/index.ts` with header-based webhook routing, deterministic fallback delivery keys, `'DELETE'` HTTP method, and Gitea `Draft: ` title support
- [ ] Harden `apps/control-plane/src/app.ts` and `apps/control-plane/src/orchestrator-store.ts` with durable webhook deduplication via `audit_events`, default-branch `push` sync fence, `(project_id, external_id)` `review_merged` lookup, and role-scoped `verificationCommands` override
- [ ] Add unit and integration tests for all 4 changes and verify with `pnpm build`, `pnpm typecheck`, and `pnpm test`
