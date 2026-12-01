# Tasks: 010 Durable PG Control Plane & Worker Auth

- [ ] Add `packages/db/migrations/0002_runtime_hardening.sql` and update `schema.test.ts`
- [ ] Extend `PgOrchestrationRepository` (`completeTaskFenced`, `resolveHumanGate`, templates, evidence, PRs, quota lock, exclude `system` tasks)
- [ ] Update `PgSpecStore` to persist spec metadata (`title`, `targetPaths`, `lint`) and use `resolve_project_by_forge_repo`
- [ ] Harden `DagSchedulerEngine` (`claimNextTask` excludes `system`, `claimSpecificTask`, immutable `headSha`/`diffSha` on `script` verify)
- [ ] Harden `apps/control-plane` (`WORKER_AUTH_TOKEN` fail-closed auth, RBAC for `approver`/`admin`, fail-closed `expectedDiffSha`/`exitCode`/attestation digests, background lease reaper)
- [ ] Wire `WORKER_AUTH_TOKEN` header in `apps/worker`
- [ ] Add unit & integration tests covering worker auth, system task isolation, fail-closed `exitCode`/SHA/approval checks, and schema invariants
- [ ] Verify with `pnpm typecheck && pnpm test && pnpm build`
