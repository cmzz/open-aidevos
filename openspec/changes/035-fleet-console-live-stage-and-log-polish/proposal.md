# Proposal: Fleet Console Live Stage Pills & Sandbox Timeline Polish

## Why
Visual QA of the self-bootstrapped Fleet Console (`Screen 3` Fleet Tower and `Screen 4` PR Evidence Cockpit) revealed two UX rough edges:
1. In Screen 4 (`Live Sandbox Progress`), milestone log entries where `chunk` equals `stage` (e.g., `hydrate_started`) render the exact same string twice (once as a badge and again inside a `<pre>` block) with raw ISO timestamps and no step-duration context.
2. In Screen 3 (`Fleet Tower`), active `running` runs do not show which sandbox phase (`hydrate` / `agent` / `verify`) is currently executing in real time from SSE `task_log` events.

## What Changes
- **Formatting helpers (`apps/web/src/log-format.ts`)**:
  - Export `formatSandboxStageLabel(stage: string): string` mapping known worker milestones (`hydrate_started`, `agent_started`, `agent_completed`, `verifier_started`, `verifier_completed`) to concise human-readable labels while gracefully formatting unknown stages.
  - Export `formatStepDurationMs(prevIso: string | undefined, currIso: string): string | null` returning a compact elapsed delta (e.g. `+1.7s`, `+3m 12s`) when valid timestamps are provided.
  - Export `isRedundantMilestoneChunk(stage: string, chunk: string): boolean` returning `true` when `stripAnsiCodes(chunk).trim() === stage.trim()` (or empty).
- **Screen 4 Live Sandbox Progress (`apps/web/src/App.tsx`, `apps/web/src/styles.css`)**:
  - Render compact milestone rows showing the friendly stage badge, timestamp, optional step-duration pill (`+Xs`), and omit the redundant `<pre>` block when `isRedundantMilestoneChunk(entry.stage, entry.chunk)` is `true` (while still showing `<pre>` with `stripAnsiCodes` whenever substantive log output exists).
- **Screen 3 Fleet Tower Live Stage Pill (`apps/web/src/App.tsx`)**:
  - Maintain a `runLiveStage: Record<string, string>` map updated from incoming SSE `task_log` events and display the latest formatted stage pill on active `running` rows in Screen 3.
- **Unit Tests (`apps/web/src/log-format.test.ts`)**:
  - Add Vitest unit tests covering `formatSandboxStageLabel`, `formatStepDurationMs`, `isRedundantMilestoneChunk`, and `stripAnsiCodes`.

## Target Paths
- `apps/web/package.json`
- `apps/web/src/log-format.ts`
- `apps/web/src/log-format.test.ts`
- `apps/web/src/App.tsx`
- `apps/web/src/styles.css`

## Acceptance Criteria
- Screen 4 `Live Sandbox Progress` no longer prints duplicate `hydrate_started` / `agent_started` text lines when `chunk === stage`, and shows human-friendly stage labels + step durations.
- Screen 3 `Fleet Tower` updates running rows with the latest live stage badge from SSE `task_log` events.
- `apps/web/src/log-format.test.ts` passes under Vitest and `pnpm --filter @aidevos-open/web build && pnpm --filter @aidevos-open/web typecheck` pass cleanly.

## Verification Commands
- `pnpm --filter @aidevos-open/contracts build`
- `pnpm --filter @aidevos-open/web build`
- `pnpm --filter @aidevos-open/web typecheck`
- `pnpm --filter @aidevos-open/web test`
