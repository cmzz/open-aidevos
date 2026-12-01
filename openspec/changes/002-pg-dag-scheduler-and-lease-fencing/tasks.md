# Tasks

- [ ] Implement Postgres repository layer in `packages/db/src/repositories/` for `orgs`, `projects`, `specs`, `workflow_templates`, `runs`, `tasks`, `task_edges`, `quota_policies`, `resource_locks`, and `audit_events` using `withOrgTransaction`.
- [ ] Implement `POST /api/v1/runs`, `POST /api/v1/batches`, `GET /api/v1/runs`, and `GET /api/v1/runs/:id` in `apps/control-plane`.
- [ ] Implement worker lease protocol endpoints (`POST /api/v1/worker/claim`, `POST /api/v1/worker/heartbeat`, `POST /api/v1/worker/complete`) with strict SQL fencing checks.
- [ ] Implement bounded `failure_loop` generation advancement and paginated lease reaper loop in `packages/orchestration`.
- [ ] Add real PostgreSQL integration & fault-injection tests proving stale worker callbacks are rejected (`409`), idempotent `request_key` replay works, and concurrent specs on the same base branch execute in parallel.
- [ ] Verify with `pnpm build && pnpm typecheck && pnpm test`.
