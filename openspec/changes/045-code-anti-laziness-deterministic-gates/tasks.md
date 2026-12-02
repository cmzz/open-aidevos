# Tasks: 045-code-anti-laziness-deterministic-gates

- [ ] Implement and export `evaluateCodeAntiLaziness` in `packages/sandbox/src/diff-policy.ts` (Target Path Coverage `MISSING_TARGET_PATH`, Mandatory Test-Delta `MISSING_TEST_DELTA`, and `EMPTY_CANDIDATE_DIFF`).
- [ ] Add comprehensive unit tests in `packages/sandbox/src/diff-policy.test.ts` covering `028a`-style missing target paths, `030b`-style 0-test changes, directory/glob prefixes, `(new)` annotations, docs-only exemptions, and compliant candidates.
- [ ] Wire `evaluateCodeAntiLaziness` into offline `verify` execution in `apps/worker/src/index.ts` returning `failureCode: 'anti_laziness_gate_failed'` with structured rework feedback in `output.logs` & `output.antiLaziness` (preserving `compose-demo` and synthetic fault-gate compatibility).
- [ ] Add worker offline verification tests in `apps/worker/src/anti-laziness.test.ts`.
- [ ] Verify with `pnpm build`, `pnpm typecheck`, `pnpm --filter @aidevos-open/sandbox test`, and `pnpm --filter @aidevos-open/worker test`.
