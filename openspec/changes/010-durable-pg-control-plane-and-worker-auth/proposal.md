# Proposal: Durable PostgreSQL Control Plane State Machine & Worker Workload Auth

## Why
`apps/control-plane` currently keeps `DagSchedulerEngine` and `TrustedEvidenceAndPublisher` in process memory even when `DATABASE_URL` is configured, leaves `/api/v1/worker/*` unauthenticated in `AUTH_MODE=oidc`, lets workers claim `system` publish tasks, and inherits a schema defect in `prs_one_active` (which includes `'stale'` and blocks `generation + 1` auto-rebase in PostgreSQL).

## What Changes
- Add `packages/db/migrations/0002_runtime_hardening.sql`:
  - Fix `prs_one_active` unique index to `WHERE state IN ('intent', 'reconciling', 'open')` (excluding `'stale'`).
  - Enforce `FORCE ROW LEVEL SECURITY` on all 11 org-scoped tables.
  - Add `specs.metadata` JSONB (persisting `title`, `targetPaths`, `lint`), `runs.diff_sha` / `runs.source_ref`, and `tasks.output` JSONB.
  - Add `SECURITY DEFINER` function `resolve_project_by_forge_repo` so webhook ingress resolves projects safely under `NOBYPASSRLS`.
- Extend `PgOrchestrationRepository` with `upsertWorkflowTemplate`, `listWorkflowTemplates`, `completeTaskFenced` (DB-clock 6-tuple fencing + atomic downstream advance / bounded `failure_loop`), `resolveHumanGate`, `claimSpecificSystemTask`, evidence/PR persistence, and quota-serialized `claimNextTask` excluding `human_gate` and `system`.
- Harden `apps/control-plane`:
  - Authenticate `/api/v1/worker/*` via `WORKER_AUTH_TOKEN` (fail-closed when `AUTH_MODE=oidc` or token configured).
  - Refine OIDC RBAC so `approver` role can call `/approve` and `/reject` without requiring `operator`, and `admin` guards `/admin/reap-leases`.
  - Enforce fail-closed verification/approval checks (`expectedDiffSha` mandatory when present, `script` cannot overwrite `run.headSha`/`diffSha`, missing `exitCode` fails closed, exact `pubTask.id` claim on publish).
  - Add background lease reaper and structured logging in `server.ts`.

## Blueprint & Benchmark Heritage
- Extends `002-pg-dag-scheduler-and-lease-fencing` and `007-enterprise-oidc-rls-and-llm-gateway` from standalone library primitives to full runtime enforcement.

## Explicit Non-Goals
- Does not yet wire remote Git mirrors or sandboxed Coding CLI execution (handled in `011`).
- Does not yet implement S3/MinIO `ObjectStore` (handled in `012`).

## Target Paths
- `packages/db/migrations/0002_runtime_hardening.sql`
- `packages/db/src/`
- `packages/orchestration/src/`
- `apps/control-plane/src/`
- `apps/worker/src/`

## Acceptance Criteria
- `0002_runtime_hardening.sql` applies cleanly on PostgreSQL 16 with `FORCE ROW LEVEL SECURITY` and `'stale'` excluded from `prs_one_active`.
- Unauthenticated `/api/v1/worker/*` calls return `401` when `AUTH_MODE=oidc` or `WORKER_AUTH_TOKEN` is set.
- Workers cannot claim `system` publish tasks; `script` completions cannot overwrite candidate `headSha`/`diffSha` or default missing `exitCode` to `0`.
- `PgSpecStore` preserves `title`, `targetPaths`, and `lint` across restarts and resolves webhooks under `NOBYPASSRLS`.

## Verification Commands
- `pnpm typecheck`
- `pnpm test`
- `pnpm build`
