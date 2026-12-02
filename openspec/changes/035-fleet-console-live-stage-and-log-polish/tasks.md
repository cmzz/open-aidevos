# Tasks: 035 Fleet Console Live Stage Pills & Sandbox Timeline Polish

- [ ] Add `"test": "vitest run"` script to `apps/web/package.json`
- [ ] Add `formatSandboxStageLabel`, `formatStepDurationMs`, and `isRedundantMilestoneChunk` helpers to `apps/web/src/log-format.ts`
- [ ] Add Vitest unit tests in `apps/web/src/log-format.test.ts` covering all formatting helpers
- [ ] Update Screen 4 `Live Sandbox Progress` in `apps/web/src/App.tsx` and `apps/web/src/styles.css` to omit redundant milestone `<pre>` blocks and show friendly stage badges + step-duration pills
- [ ] Track latest live stage per `runId` from SSE `task_log` events in `apps/web/src/App.tsx` and display a live stage pill on running rows in Screen 3 `Fleet Tower`
- [ ] Verify cleanly using the verification commands in `proposal.md`
