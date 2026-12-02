# Proposal: Worker Rolling-Restart Resilience, SSE Envelope Unwrap & Archive Sync Tests

## Context
Continuous self-bootstrapping uncovered three concrete operational and quality gaps:
1. When `control-plane` undergoes a rolling restart, `apps/worker/src/index.ts` crashes with an uncaught `TypeError: fetch failed (ECONNREFUSED)` inside `runWorkerLoop()` instead of logging the transient error and retrying cleanly; additionally, `docker-compose.yml` lacks `restart: unless-stopped` on long-lived services.
2. In `apps/web/src/App.tsx`, the `task_log` SSE listener parses `event.data` directly as `LiveLogEntry`, whereas `emitOrgEvent(orgId, 'task_log', entry)` wraps the entry inside `{ type, payload, timestamp }`, delaying real-time UI updates until the next `/logs` poll.
3. OpenSpec `023` implemented automatic spec archiving on Git re-sync (`archiveSpecChange`), but omitted the automated integration test in `apps/control-plane/src/app.test.ts`.

## Scope & Target Paths
- `apps/worker/src/index.ts`
- `apps/web/src/App.tsx`
- `apps/control-plane/src/app.test.ts`
- `docker-compose.yml`

## Acceptance Criteria
1. **Worker Transient Poll Resilience (`apps/worker/src/index.ts`)**:
   - Wrap `runWorkerOnce(...)` inside the worker loop (`runWorkerLoop` / main loop) in a `try/catch` so transient network errors (`ECONNREFUSED`, timeouts, 5xx) log a concise warning and sleep `pollIntervalMs` before retrying — never crashing the worker process on a Control Plane rolling restart.
2. **Compose Auto-Restart Policy (`docker-compose.yml`)**:
   - Add `restart: unless-stopped` to long-lived services (`postgres`, `gitea`, `demo-gateway`, `control-plane`, `worker`) while keeping one-shot `bootstrap` without restart.
3. **Instant SSE `task_log` Unwrapping (`apps/web/src/App.tsx`)**:
   - In the `task_log` EventSource listener, unwrap `const parsed = JSON.parse(...); const entry = (parsed?.payload ?? parsed) as LiveLogEntry;` and deduplicate/append cleanly so milestones appear instantaneously via SSE.
4. **Archive Sync Integration Test (`apps/control-plane/src/app.test.ts`)**:
   - Add a clean, readable multi-line Vitest test verifying that after syncing an OpenSpec and moving its folder into `openspec/changes/archive/`, re-syncing returns the `changeKey` in `summary.archived` and updates the stored spec's `state` to `'archived'`.
5. All package builds, typechecks (`web`, `control-plane`, `worker`), `web` Vite build, and unit tests (`control-plane`, `worker`) pass cleanly.

## Verification Commands
- `pnpm --filter "./packages/*" build`
- `pnpm --filter @aidevos-open/web typecheck`
- `pnpm --filter @aidevos-open/web build`
- `pnpm --filter @aidevos-open/control-plane typecheck`
- `pnpm --filter @aidevos-open/worker typecheck`
- `pnpm --filter @aidevos-open/control-plane test`
- `pnpm --filter @aidevos-open/worker test`
