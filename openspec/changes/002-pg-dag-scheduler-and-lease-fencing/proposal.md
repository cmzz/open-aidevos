# Proposal: PostgreSQL DAG Scheduler, Fair Queueing, and Strict Lease Fencing

## Why
Multi-Spec → Multi-PR delivery requires a single durable state machine that schedules 10–100 concurrent runs safely across worker crashes, restarts, and bounded rework loops without stale workers corrupting newer attempts.

## What Changes
- Wire the 12-table PostgreSQL schema (`packages/db/migrations/0001_initial.sql`) into `apps/control-plane` and `packages/orchestration`.
- Implement transactional run creation (`POST /api/v1/runs` and `POST /api/v1/batches`) compiling frozen `specs` + `workflow_templates` into `runs`, `tasks`, and `task_edges` in one ACID transaction with `request_key` idempotency.
- Implement `FOR UPDATE SKIP LOCKED` fair org task claiming (60s lease, 15s heartbeat) with strict DB-clock fencing on `(org_id, run_id, task_id, generation, lease_epoch, lease_owner)`.
- Implement bounded `failure_loop` generation bumping (`generation + 1`, resetting downstream nodes and invalidating stale approvals), explicit `resource_locks` acquisition in lexicographical order, and an expired-lease reaper with zero `LIMIT 50` truncation trap.

## Blueprint & Benchmark Heritage
- Inherits Harness non-Turing-complete SOP compiler and coalescer from `aidevos`, while fixing the two critical defects uncovered by Codex audit (missing `lease_epoch/owner` check on terminal completion and hard-coded `LIMIT 50` recovery scan).
- Absorbs **Stripe Minions** bounded 2-retry circuit breaker and **Codex Chief Architect** 12-table schema + fencing invariants.

## Explicit Non-Goals
- No billing reservations or commercial sizing gates in admission.
- No Kubernetes Job orchestration yet (Wave 3 `009`).

## Target Paths
- `packages/db/src/`
- `packages/orchestration/src/`
- `apps/control-plane/src/`
