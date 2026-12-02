# Tasks: 048a-worker-repro-probe-and-spec-cross-review

- [ ] Add optional `expectFailure: z.boolean().optional()` to `SopNodeSchema` in `packages/contracts/src/index.ts`.
- [ ] Extend `packages/openspec/src/spec-slop-guard.ts` with optional Gate 7 (`spec-cross-review`) that enforces heterogeneous author/reviewer models and fails closed on rejected verdicts while preserving 6-gate default when omitted.
- [ ] Add Gate 7 unit tests in `packages/openspec/src/spec-slop-guard.test.ts`.
- [ ] Add `evaluateReproProbeResult`, `buildSpecCrossReviewPrompt`, and `parseSpecCrossReviewOutput` to `apps/worker/src/issue-roles.ts`.
- [ ] Wire `task.input.role === 'repro'` in `apps/worker/src/index.ts` (`task.kind === 'script'`) to run offline `--network=none` `:ro` against `run.baseSha` and evaluate via `evaluateReproProbeResult`.
- [ ] Add opt-in workflow template `templates/workflows/issue-triage-to-spec-bug-repro.yaml`.
- [ ] Add comprehensive tests in `apps/worker/src/repro-and-spec-review.test.ts`.
- [ ] Run `pnpm build`, `pnpm typecheck`, `pnpm --filter @aidevos-open/openspec test`, and `pnpm --filter @aidevos-open/worker test`.
