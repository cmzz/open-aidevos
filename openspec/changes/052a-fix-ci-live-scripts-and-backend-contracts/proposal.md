# OpenSpec Change: 052a-fix-ci-live-scripts-and-backend-contracts

## Why

Our 3-subagent audit and live GitHub Actions CI inspection uncovered four concrete backend / live-verification defects that must be fixed immediately:

1. **GitHub Actions `live-infra` fails on `scripts/verify-live-infra.mjs`**: Line 57 asserts only 2 migrations (`0001_initial`, `0002_runtime_hardening`), while the repository now has 3 migrations (`0003_issue_intake`). Both `scripts/verify-live-infra.mjs` and `scripts/verify-e2e-live-pr.mjs` also default to the Node 24 Alpine image instead of the Node 22 Alpine image ("node:22-alpine").
2. **Historical generation evidence ignores `?generation=`**: `GET /api/v1/runs/:id/evidence` in `apps/control-plane/src/app.ts` ignores `request.query.generation` and never returns `availableGenerations`, breaking `/runs/:runId/g/:generation`.
3. **`GET /api/v1/capacity` omits 3 of 5 `quota_policies` columns under PostgreSQL**: `max_queued_runs`, `max_cpu_millis`, and `max_memory_mib` are not selected, leaving `—` placeholders on `CapacityPage`.
4. **Jira/Linear webhook secrets are not wired in `apps/control-plane/src/server.ts`**: `buildControlPlaneApp(...)` is called without `trackerWebhookSecrets` (`JIRA_WEBHOOK_SECRET` / `LINEAR_WEBHOOK_SECRET`), causing live Jira/Linear webhooks to always fail with `401`.

## What Changes

1. **Fix Live CI Verification Scripts (`scripts/verify-live-infra.mjs` and `scripts/verify-e2e-live-pr.mjs`)**:
   - In `scripts/verify-live-infra.mjs`: assert all 3 migrations (`0001_initial`, `0002_runtime_hardening`, `0003_issue_intake`), verify `issue_intakes` RLS isolation under `aidevos_app` (`NOBYPASSRLS`), and standardize sandbox image to `"node:22-alpine"`.
   - In `scripts/verify-e2e-live-pr.mjs`: standardize sandbox image to `"node:22-alpine"` and update stale 12-table log message to 13-table.
2. **Support `?generation=N` and complete `GET /api/v1/capacity` (`apps/control-plane/src/app.ts`)**:
   - In `GET /api/v1/runs/:id/evidence`: parse optional positive integer query param `generation`. Filter returned `evidence`, `parsedDiff` (recomputed from that generation's `candidate-*` diff if present), and `tasks` to the requested generation (defaulting to `detail.run.generation`), and include `selectedGeneration` and `availableGenerations: number[]` (sorted unique generations present in tasks/evidence + `detail.run.generation`).
   - In `GET /api/v1/capacity`: select `org_id, max_active_tasks, max_queued_runs, max_run_seconds, max_cpu_millis, max_memory_mib` from `quota_policies` and return `maxConcurrentRuns: row.max_queued_runs`, `maxConcurrentTasks: row.max_active_tasks`, `sandboxTimeoutSec: row.max_run_seconds`, `maxQueuedRuns: row.max_queued_runs`, `maxCpuMillis: row.max_cpu_millis`, `maxMemoryMib: row.max_memory_mib`.
3. **Wire `trackerWebhookSecrets` in `apps/control-plane/src/server.ts`**:
   - Pass `trackerWebhookSecrets: { jira: process.env.JIRA_WEBHOOK_SECRET, linear: process.env.LINEAR_WEBHOOK_SECRET }` into `buildControlPlaneApp(...)` when either env var is non-empty.
4. **Tests (`apps/control-plane/src/capacity-api.test.ts`)**:
   - Update PG capacity test to assert all 5 `quota_policies` columns are selected and mapped cleanly.
   - Add an integration test verifying `GET /api/v1/runs/:id/evidence?generation=1` returns `selectedGeneration: 1`, `availableGenerations`, and generation-scoped evidence.

## Acceptance Criteria

1. `scripts/verify-live-infra.mjs` verifies all 3 migrations (`0001_initial`, `0002_runtime_hardening`, `0003_issue_intake`), `issue_intakes` RLS under `NOBYPASSRLS`, and uses `"node:22-alpine"` (matching `scripts/verify-e2e-live-pr.mjs`).
2. `GET /api/v1/runs/:id/evidence?generation=N` filters evidence to generation `N` and returns `selectedGeneration` and `availableGenerations`.
3. `GET /api/v1/capacity` returns all 5 PostgreSQL `quota_policies` columns cleanly with zero commercialization fields.
4. `apps/control-plane/src/server.ts` wires `JIRA_WEBHOOK_SECRET` and `LINEAR_WEBHOOK_SECRET` into `trackerWebhookSecrets`.
5. `pnpm build`, `pnpm typecheck`, and `pnpm --filter @aidevos-open/control-plane test` all pass cleanly.

## Target Paths

- `scripts/verify-live-infra.mjs`
- `scripts/verify-e2e-live-pr.mjs`
- `apps/control-plane/src/app.ts`
- `apps/control-plane/src/server.ts`
- `apps/control-plane/src/capacity-api.test.ts`

## Verification Commands

- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/control-plane test`
