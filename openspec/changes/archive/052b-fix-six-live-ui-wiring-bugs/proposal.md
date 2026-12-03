# OpenSpec Change: 052b-fix-six-live-ui-wiring-bugs

## Why

Our line-by-line UI-backend contract audit discovered 5 silent live wiring breakages in `apps/web` that currently break core interactive actions:

1. **SSE live sandbox logs and evidence invalidation are dropped**: Control Plane emits `{ type, payload, timestamp }`, while `apps/web/src/lib/workspace.tsx` reads `record.runId` / `record.stage` / `record.chunk` at top level instead of unwrapping `record.payload`. Additionally, `apps/web/src/lib/api.ts` never fetches `GET /api/v1/runs/:id/logs`, leaving reloaded runs with empty sandbox logs.
2. **"Approve & Publish PR/MR" never publishes**: `ReviewQueuePage.tsx` and `RunWorkbenchPage.tsx` call `api.decideRun(..., true, ...)` without `publishNow: true`, causing approved runs to stall in `publishing`.
3. **Epic `1 -> N` Decomposition always 404s**: `IssuesPage.tsx` passes `intake.issueNumber` instead of UUID `intake.id` to `POST /api/v1/projects/:id/issue-intakes/:intakeId/decompose`, and `IssueIntake` in `types.ts` does not declare `id: string`.
4. **Sync Specs toast prints `undefined`**: `SpecsPage.tsx` reads `res.discovered` and `res.frozen` instead of the real backend response `{ created, unchanged, rejected, archived }`.

## What Changes

1. **Fix SSE Envelope Unwrapping & Historical Logs Hydration (`apps/web/src/lib/workspace.tsx`, `apps/web/src/lib/api.ts`, `apps/web/src/features/cockpit/RunWorkbenchPage.tsx`)**:
   - Export pure helper `parseSseEventEnvelope(raw: string)` in `apps/web/src/lib/workspace.tsx` (or unwrap `record.payload` when `typeof record.payload === 'object' && record.payload !== null`) so `task_log` events extract `runId`, `stage`, `chunk`, `timestamp` from `payload` and `evidenceRunIds` invalidation fires cleanly.
   - Add `getRunLogs(runId: string): Promise<Array<{ timestamp: string; stage: string; chunk: string }>>` in `apps/web/src/lib/api.ts` calling `GET /api/v1/runs/${runId}/logs` (`entries ?? []`).
   - In `RunWorkbenchPage.tsx`: query `api.getRunLogs(runId)` and merge historical log entries with live SSE `sandboxLogs[runId]` (deduplicated by timestamp+stage+chunk) so reloading a run displays persisted sandbox milestone logs immediately.
2. **Pass `publishNow: true` on Approve (`apps/web/src/lib/api.ts`, `apps/web/src/features/reviews/ReviewQueuePage.tsx`, `apps/web/src/features/cockpit/RunWorkbenchPage.tsx`)**:
   - Update `decideRun` in `apps/web/src/lib/api.ts` to accept `publishNow?: boolean` (defaulting to `true` when approving via "Approve & Publish PR/MR") and include `publishNow` in the `POST /api/v1/runs/${runId}/approve` body; pass `publishNow: true` explicitly from `ReviewQueuePage.tsx` and `RunWorkbenchPage.tsx`.
3. **Use UUID `intake.id` for `1 -> N` Decompose (`apps/web/src/lib/types.ts`, `apps/web/src/features/issues/IssuesPage.tsx`)**:
   - Add `id: string` to `IssueIntake` in `apps/web/src/lib/types.ts`.
   - Pass `decomposeTarget.id` (UUID, never `issueNumber`) to `api.decomposeIssueIntake(activeProjectId, decomposeTarget.id, ...)` in `IssuesPage.tsx`.
4. **Fix `Sync from Git` Toast Counts (`apps/web/src/lib/api.ts`, `apps/web/src/features/specs/SpecsPage.tsx`)**:
   - Type `syncSpecs` return as `{ created?: SpecRevision[]; unchanged?: SpecRevision[]; rejected?: unknown[]; archived?: unknown[]; sourceSha?: string }`.
   - Display accurate counts in `SpecsPage.tsx` toast (e.g. `created.length`, `unchanged.length`, `rejected.length` — never `undefined`).
5. **Unit Tests (`apps/web/src/ui-gap-closure.test.ts`)**:
   - Test `parseSseEventEnvelope` unwrapping nested `{ type: 'task_log', payload: { runId, stage, chunk } }` envelopes cleanly.
   - Test `api.decideRun` sends `publishNow: true` on approve, `api.getRunLogs` hits `/api/v1/runs/:id/logs`, and `api.decomposeIssueIntake` uses UUID `intakeId`.

## Acceptance Criteria

1. `parseSseEventEnvelope` unwraps nested `{ type, payload }` SSE events cleanly, and `RunWorkbenchPage.tsx` hydrates persisted logs from `GET /api/v1/runs/:id/logs`.
2. Clicking "Approve & Publish PR/MR" in `ReviewQueuePage.tsx` and `RunWorkbenchPage.tsx` sends `publishNow: true` alongside `expectedGeneration`, `expectedHeadSha`, and `expectedDiffSha`.
3. `IssuesPage.tsx` sends UUID `intake.id` to `/issue-intakes/:intakeId/decompose`.
4. `SpecsPage.tsx` `Sync from Git` toast displays real `created`/`unchanged`/`rejected` counts with zero `undefined`.
5. `pnpm build`, `pnpm typecheck`, and `pnpm --filter @aidevos-open/web test` all pass cleanly.

## Target Paths

- `apps/web/src/lib/types.ts`
- `apps/web/src/lib/api.ts`
- `apps/web/src/lib/workspace.tsx`
- `apps/web/src/features/issues/IssuesPage.tsx`
- `apps/web/src/features/reviews/ReviewQueuePage.tsx`
- `apps/web/src/features/cockpit/RunWorkbenchPage.tsx`
- `apps/web/src/features/specs/SpecsPage.tsx`
- `apps/web/src/ui-gap-closure.test.ts`

## Verification Commands

- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/web test`
