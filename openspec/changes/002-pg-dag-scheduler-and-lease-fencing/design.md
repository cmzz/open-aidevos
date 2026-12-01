# Design: PostgreSQL DAG Scheduler & Lease Fencing

## Key Transactional Flows
1. **Create Run / Batch**:
   - Resolve `spec` (must be `frozen`), `template`, and pinned `base_sha`.
   - Enforce idempotency on `(org_id, project_id, request_key)`: same `input_sha` returns existing run; mismatched `input_sha` returns HTTP `409`.
   - Insert `runs`, `tasks` (entry nodes `ready`, others `waiting`), and `task_edges` in one transaction with `SET LOCAL app.org_id`.
2. **Claim Task (`POST /api/v1/worker/claim`)**:
   - Enforce org `quota_policies.max_active_tasks`.
   - Select next `ready` task with `available_at <= now()` using `FOR UPDATE SKIP LOCKED`, acquire any declared `resource_locks` in sorted order (deferring if contended), increment `lease_epoch`, set `state = 'leased'`, `lease_owner`, and `lease_until = now() + interval '60 seconds'`.
3. **Heartbeat & Complete (`POST /api/v1/worker/heartbeat`, `POST /api/v1/worker/complete`)**:
   - Single SQL `UPDATE ... WHERE org_id=$1 AND run_id=$2 AND id=$3 AND generation=$4 AND lease_epoch=$5 AND lease_owner=$6 AND state IN ('leased','running') AND lease_until >= now()`.
   - Zero rows updated → return `409 stale_lease` and discard payload.
   - On `verification_failed` with available `failure_loop` and `run.rework_left > 0` (and non-duplicate fingerprint): increment `runs.generation`, decrement `rework_left`, increment `task_edges.loops_used`, reset target + intermediate tasks to `generation + 1`.
4. **Lease Reaper**:
   - Paginated loop scanning all expired leases (`lease_until < now()`), releasing `resource_locks`, and re-queueing or failing attempts per `max_attempts`.
