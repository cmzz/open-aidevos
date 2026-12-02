# Tasks: 028a3 Control-Plane Durable Webhook Dedupe, Default-Branch Sync Fence & Role-Scoped Commands

- [ ] Add durable Postgres `audit_events` webhook deduplication (`event_key = webhook:<forgeKind>:<repoId>:<deliveryId>`) in `apps/control-plane/src/app.ts` (preserving in-memory fallback in non-PG mode)
- [ ] Restrict `push` OpenSpec sync in `apps/control-plane/src/app.ts` strictly to `refs/heads/${project.defaultBranch}` and match `review_merged` by `(org_id, project_id, external_id)` before `headSha` fallback
- [ ] Scope `specMeta.verificationCommands` override in `apps/control-plane/src/orchestrator-store.ts` strictly to `t.input.role === undefined || t.input.role === 'verify'`
- [ ] Add tests in `apps/control-plane/src/` and verify using `proposal.md` commands
