# Operations and fault certification

## Live run visibility

Subscribe to server-sent events at `GET /api/v1/events` for run, task, and `task_log` updates. Fetch the bounded live sandbox history with `GET /api/v1/runs/:id/logs`; entries include hydration, agent, and verifier milestones. Prometheus counters and request metrics are exposed at `/metrics`.

From a terminal, `pnpm cli` provides the operator loop:

```bash
pnpm cli status <run-id>
pnpm cli logs <run-id>
pnpm cli runs
```

Use the control-plane action `POST /api/v1/runs/:id/reconcile-publish` after a publisher or network disconnect. It re-reads durable evidence and converges an eligible exact-SHA publication idempotently.

## Lease recovery and failure handling

The lease reaper expires workers using database time and fences every heartbeat and terminal transition by `(org_id, run_id, task_id, generation, lease_epoch, lease_owner)`. Retryable infrastructure failures use bounded backoff; verification and policy failures remain fail-closed and only follow explicitly bounded `failure_loop` edges. A rebase or approved rework creates the next generation and invalidates prior evidence.

## Six-gate live multi-instance certification

Run the live certification suite before a release:

```bash
pnpm verify:fault-gates-live
```

The six gates cover tamper/SHA drift, stale-worker lease fencing and reaping, Forge timeout idempotency with post-PR `/reconcile-publish`, concurrent multi-instance soak and quota behavior, enterprise isolation (RLS, custom CA, and credential stripping), and the offline read-only verifier boundary. The suite must report zero violations and zero duplicate active PRs.
