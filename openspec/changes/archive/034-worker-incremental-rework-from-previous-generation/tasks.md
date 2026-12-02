# Tasks: 034 Worker Incremental Rework from Previous Generation Candidate Bundle

- [ ] Add `restorePreviousGenerationCandidate` helper in `apps/worker/src/index.ts` to find the highest-epoch `g(n-1)` bundle, verify `run.baseSha` ancestry, and restore `g(n-1)` file edits onto `workdir` while keeping `HEAD` at `run.baseSha`
- [ ] Wire `restorePreviousGenerationCandidate` into `implement` before hydration/agent start when `run.generation > 1` and `claimed.previousFailureFeedback` is present, and pass `reworkBaseRestored` into `buildAgentMissionPrompt`
- [ ] Add unit tests in `apps/worker/src/index.test.ts` covering incremental `g1 -> g2` restoration and rebased `baseSha` safe skip
- [ ] Verify with `pnpm build`, `pnpm typecheck`, and `pnpm test`
