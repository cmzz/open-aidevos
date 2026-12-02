# Proposal: Live Sandbox Progress Panel, Stale Cockpit Reset & Archived Spec Filter

## Context
Real parallel self-bootstrapping runs uncovered three direct Fleet Console (`apps/web`) UX gaps:
1. OpenSpec `021` delivered `GET /api/v1/runs/:id/logs` and SSE `task_log` events, but `apps/web/src/App.tsx` does not yet subscribe to `task_log` or display the live sandbox lifecycle milestones (`hydrate_started`, `agent_started`, `agent_completed`, `verifier_started`, `verifier_completed`) inside **Screen 4 (PR Evidence Cockpit)**.
2. Clicking **Inspect Evidence** for a different run in **Screen 3 (Fleet Tower)** currently leaves the previous run's `evidenceView` visible until the async fetch completes, causing stale diffs and disabled buttons to flash briefly.
3. Once archived OpenSpecs are marked `state === 'archived'`, **Screen 1 (Spec Intake)** still mixes archived specs into the active spec grid and counter instead of hiding them by default with an optional `Show Archived` toggle.

## Scope & Target Paths
- `apps/web/src/App.tsx`

## Acceptance Criteria
1. **Stale Evidence Reset**: Whenever `activeRunId` changes (or **Inspect Evidence** is clicked for a different run), immediately clear `evidenceView` to `null` and clear live logs to `[]`, displaying a clean `"Loading SHA-bound evidence..."` state while fetching `/api/v1/runs/${activeRunId}/evidence` so a previous run's data never flashes.
2. **Live Sandbox Progress Timeline in Screen 4**:
   - Fetch `/api/v1/runs/${activeRunId}/logs` when viewing a run, and listen for SSE `task_log` events on the existing `EventSource('/api/v1/events')` (appending matching `runId` entries live in memory, bounded to the latest 200 entries).
   - Render a concise **Live Sandbox Progress** panel in Screen 4 showing each milestone's `stage`, `timestamp`, and sanitized `chunk` (using `stripAnsiCodes`), visible both while a run is `running` and after completion when entries exist.
3. **Archived Spec Filtering in Screen 1**:
   - Compute active specs (`specs.filter((s) => s.state !== 'archived')`) and archived specs (`specs.filter((s) => s.state === 'archived')`).
   - Show active spec count on the `1. Spec Intake` tab button and display active specs by default, with a clean `Show Archived (N)` toggle button when `archivedSpecs.length > 0`.
4. Maintain clean, readable multi-line TypeScript formatting and pass `pnpm --filter @aidevos-open/web typecheck` and `pnpm --filter @aidevos-open/web build` with zero errors.

## Verification Commands
- `pnpm --filter @aidevos-open/web typecheck`
- `pnpm --filter @aidevos-open/web build`
