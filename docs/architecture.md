# Architecture

`aidevos-open` is designed around a single verifiable delivery chain:

```text
Frozen OpenSpec -> PostgreSQL State Machine -> Isolated Worker & Sandboxes -> Signed Evidence -> Exact-SHA PR/MR
```

## 1. Execution Layer Separation

- **Control Plane (`apps/control-plane`)**: API, OIDC/RBAC auth, OpenSpec ingestion, SOP compiler, DAG scheduler, lease coordinator, trusted PR/MR publisher.
- **Worker (`apps/worker`)**: Claims leased tasks via HTTP, manages bare repo mirrors, provisions ephemeral two-phase sandboxes, collects logs/bundles, and reports terminal status with `lease_epoch` fencing.
- **Sandboxes (`packages/sandbox`)**:
  - `hydrate`: Runs toolchain dependency installation against internal mirrors (`--ignore-scripts`) and produces a digest-pinned snapshot.
  - `agent`: Runs Coding CLI/ACP inside an ephemeral container with `network=gateway-only` and zero Postgres/Docker/Forge credentials.
  - `verifier`: Checks out the read-only candidate bundle inside a `--network=none` container, runs deterministic test/lint/security commands, and recomputes canonical `diff_sha`.

## 2. Minimal 12-Table PostgreSQL Schema

Defined in `packages/db/migrations/0001_initial.sql`:
- Multi-org isolation: `orgs`, `projects`, `quota_policies` (all org-scoped tables enforce Postgres RLS).
- Specification & blueprints: `specs`, `workflow_templates`.
- Execution state machine: `runs`, `tasks`, `task_edges`, `resource_locks`.
- Tamper-evident delivery truth: `artifacts_evidence` (append-only, `head_sha` and `diff_sha` explicitly separated), `pull_requests` (`intent -> reconciling -> open -> stale -> closed -> merged`), `audit_events` (append-only).

## 3. Multi-Spec -> Multi-PR Concurrency Model

- **Parallel Candidate Execution**: Each run targets an isolated candidate branch `refs/heads/ai-delivery/<org>/<run>/g<generation>`. Multiple specs targeting `main` execute and verify in parallel.
- **Explicit Shared Resource Locks**: Only resources explicitly declared by project policy acquire `resource_locks` in deterministic lexicographical order.
- **Merge Coordination**: Delegates final merge ordering to GitHub Merge Queues or GitLab Merge Trains. When rebase is required, trusted workers create `generation + 1`, re-run verification and approvals, and mark the superseded PR `stale`.
- **Lease Fencing**: Workers claim tasks with `FOR UPDATE SKIP LOCKED` (60s lease, 15s heartbeat). Every heartbeat and completion validates `(org_id, run_id, task_id, generation, lease_epoch, lease_owner)` against DB clock.
