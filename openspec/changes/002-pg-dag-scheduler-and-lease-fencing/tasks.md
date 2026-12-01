# Tasks

- [x] Implement Postgres repository layer (`packages/db/src/orchestration-repo.ts`) for `orgs`, `runs`, `tasks`, `task_edges`, `quota_policies`, `resource_locks`, and `audit_events` using `withOrgTransaction` and `FOR UPDATE SKIP LOCKED`.
- [x] Implement `POST /api/v1/runs`, `POST /api/v1/batches`, `GET /api/v1/runs`, and `GET /api/v1/runs/:id` in `apps/control-plane`.
- [x] Implement worker lease protocol endpoints (`POST /api/v1/worker/claim`, `POST /api/v1/worker/heartbeat`, `POST /api/v1/worker/complete`) with strict fencing checks.
- [x] Implement bounded `failure_loop` generation advancement and paginated lease reaper loop in `packages/orchestration`.
- [x] Add scheduling & fault-injection tests proving stale worker callbacks are rejected, idempotent `request_key` replay works, and concurrent specs on the same base branch execute in parallel.
- [x] Verify with `pnpm build && pnpm typecheck && pnpm test`.
