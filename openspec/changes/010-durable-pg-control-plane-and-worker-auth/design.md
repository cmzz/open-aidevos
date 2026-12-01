# Design: Durable PostgreSQL Control Plane & Worker Auth

## Security Boundaries
- `/api/v1/worker/*` requires `Authorization: Bearer <WORKER_AUTH_TOKEN>` verified with `crypto.timingSafeEqual` whenever `authMode === 'oidc'` or `workerAuthToken` is configured; if `authMode === 'oidc'` and no `workerAuthToken` is configured, worker endpoints fail closed (`401`).
- `claimNextTask` strictly filters `kind NOT IN ('human_gate', 'system')`; only trusted control-plane publication claims `system` tasks via `claimSpecificTask`.
- `completeTask` / `completeTaskFenced` forbids `script` tasks from mutating `run.head_sha` or `run.diff_sha` (fail-closed `sha_mismatch`).

## Database Invariants (`0002_runtime_hardening.sql`)
- `FORCE ROW LEVEL SECURITY` ensures table owners cannot accidentally bypass org RLS; runtime should still connect as a `NOBYPASSRLS` role.
- `prs_one_active` excludes `'stale'` so bounded `generation + 1` auto-rebase can mark `g1` `stale` and insert `g2` (`intent`) without violating uniqueness.
- `resolve_project_by_forge_repo` exposes only lookup by `(forge_kind, forge_instance, forge_repo_id)` for signed webhook ingress.
