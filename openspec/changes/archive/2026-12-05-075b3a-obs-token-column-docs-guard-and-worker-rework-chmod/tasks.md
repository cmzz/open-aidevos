# Tasks for Change 075b3a

- [ ] 1. Align `daily_token_usage` SQL column to `tokens_used` in `apps/control-plane/src/observability.ts` and update `apps/control-plane/src/observability.test.ts`.
- [ ] 2. Update `packages/openspec/src/docs-guard.test.ts` for `0.3.1` Helm parity (`open-aidevos-sandbox-node-codex:0.3.1`) and add `apps/worker/src` to the private model string scan.
- [ ] 3. Call `makeTreeMode(workdir, true)` after `restorePreviousGenerationCandidate(...)` in `apps/worker/src/index.ts`.
- [ ] 4. Verify with `pnpm build`, `pnpm typecheck`, and tests for `openspec`, `worker`, and `control-plane`.
