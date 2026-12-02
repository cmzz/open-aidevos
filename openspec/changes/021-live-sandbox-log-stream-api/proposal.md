# Proposal: Live Sandbox Progress Log Stream API & Verifier Clean Output

## Context
When real Coding CLIs (`codex`, `claude-code`, `opencode`) run inside isolated sandboxes for 3–10 minutes, operators currently see only a static `RUNNING` badge in Fleet Tower without visibility into whether the worker is hydrating dependencies, executing the coding agent, or running offline verification. In addition, offline verifiers emit ANSI color escape codes unless `NO_COLOR=1` is set.

## Scope & Target Paths
- `apps/control-plane/src/app.ts`
- `apps/control-plane/src/app.test.ts`
- `apps/worker/src/index.ts`

## Acceptance Criteria
1. `apps/control-plane/src/app.ts` adds a worker-authenticated endpoint `POST /api/v1/worker/logs` (automatically enforced by the existing fail-closed `/api/v1/worker/` Bearer auth hook) accepting `{ orgId, runId, taskId, generation, leaseEpoch, leaseOwner, stage, chunk }`:
   - Stores log entries in a bounded per-run ring buffer (at most 200 entries or 64 KB per `runId`, dropping oldest entries when exceeded).
   - Emits an org-scoped SSE event `task_log` via `eventBus` (`emitOrgEvent(orgId, 'task_log', entry)`).
2. `apps/control-plane/src/app.ts` adds `GET /api/v1/runs/:id/logs` (strictly org-scoped via `resolveOrgId(request)` and verifying the run belongs to that org, returning `404` otherwise) returning `{ runId, entries }`.
3. `apps/worker/src/index.ts`:
   - Adds a best-effort helper `emitWorkerLog(...)` posting concise lifecycle milestones (`hydrate_started`, `agent_started`, `agent_completed`, `verifier_started`, `verifier_completed`) to `POST /api/v1/worker/logs` with the worker Bearer token (never failing the task on transient log transport errors, never logging secrets).
   - Passes `NO_COLOR: '1'` and `FORCE_COLOR: '0'` in the offline verifier sandbox environment so test output is clean plain text.
4. `apps/control-plane/src/app.test.ts` adds clean, readable Vitest tests verifying:
   - `POST /api/v1/worker/logs` rejects unauthenticated calls with `401` when `workerAuthToken` is configured;
   - Authorized worker log ingestion stores bounded entries and broadcasts cleanly;
   - `GET /api/v1/runs/:id/logs` enforces org isolation (another org receives `404`).
5. All workspace package builds, control-plane & worker typechecks, and unit tests pass cleanly.

## Verification Commands
- `pnpm --filter "./packages/*" build`
- `pnpm --filter @aidevos-open/control-plane typecheck`
- `pnpm --filter @aidevos-open/worker typecheck`
- `pnpm --filter @aidevos-open/control-plane test`
- `pnpm --filter @aidevos-open/worker test`
