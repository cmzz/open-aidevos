# Tasks: 028a1 Issue Intake Contracts & Multi-Stage Postgres failure_loop

- [ ] Extend `SopNodeSchema` (`role`, `skipHydrate`), existing sandbox start input interface (`readOnlyWorkspace`), and export `classifyFailureCode` in `packages/contracts/src/index.ts`
- [ ] Update `PgOrchestrationRepository.completeTaskFenced` in `packages/db/src/orchestration-repo.ts` to compute BFS downstream reachability from `loopEdge.to_task` (preserving upstream `succeeded` tasks) and fail fast on `policy_denied` without consuming `rework_left`
- [ ] Add unit tests in `packages/db/src/` covering downstream-only reset and `policy_denied` fail-fast
- [ ] Verify cleanly using the verification commands in `proposal.md`
