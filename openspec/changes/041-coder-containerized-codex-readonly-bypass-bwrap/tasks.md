# Tasks: 041-coder-containerized-codex-readonly-bypass-bwrap

- [ ] Update `buildFreshContextCliPlan` in `packages/coder/src/cli-adapters.ts` so `backend: 'codex'` uses `--dangerously-bypass-approvals-and-sandbox` whenever `input.containerized === true` (including `readOnly: true`, where Docker/Kata enforces `/workspace:ro` externally) while keeping `-s read-only` / `-s workspace-write` for non-containerized execution.
- [ ] Add/update unit tests in `packages/coder/src/index.test.ts` covering all 4 `(containerized, readOnly)` combinations for `codex`.
- [ ] Verify with `pnpm build`, `pnpm typecheck`, `pnpm --filter @aidevos-open/coder test`, and `pnpm --filter @aidevos-open/worker test`.
