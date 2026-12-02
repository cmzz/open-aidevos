# Tasks: 022-live-log-panel-and-stale-cockpit-fix

- [ ] Clear `evidenceView` and live logs immediately when switching `activeRunId` and display a loading indicator in Screen 4.
- [ ] Fetch `/api/v1/runs/:id/logs` and subscribe to SSE `task_log` events to render a **Live Sandbox Progress** panel in Screen 4.
- [ ] Hide `archived` specs by default in Screen 1 with a `Show Archived (N)` toggle and active-only count on the nav tab.
- [ ] Run `pnpm --filter @aidevos-open/web typecheck` and `pnpm --filter @aidevos-open/web build`.
