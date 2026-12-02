# OpenSpec Change: 045-code-anti-laziness-deterministic-gates

## Why

Across 43 self-bootstrapped PRs, our real-world failure analysis proved that standard offline verification (`pnpm build && pnpm typecheck && pnpm test`) alone cannot catch "lazy" AI candidates that pass pre-existing tests by skipping declared work:
- Example 1 (`028a`): the agent edited only 1 of 3 declared target paths (+21 lines) and wrote **0 tests**, yet existing tests stayed green and the candidate reached `awaiting_review`.
- Example 2 (`030b`): the agent implemented a fail-open parser with **0 unit tests**, yet existing tests stayed green and the candidate reached `awaiting_review`.

While `aidevos-open` already enforces 6 offline Anti-Slop gates on **Spec PRs** (`lint_spec`), it lacks deterministic offline **Anti-Laziness gates** on **Code Implementation PRs** (`verify` script tasks). Adding deterministic Target-Path Coverage and Test-Delta gates inside offline verification catches shortcutting candidates at zero LLM token cost and automatically triggers bounded `g1 -> g2` incremental rework before human reviewers are ever disturbed.

## What Changes

1. **Deterministic Anti-Laziness evaluator in `packages/sandbox/src/diff-policy.ts` (and exported via `packages/sandbox/src/index.ts`)**:
   - Export `evaluateCodeAntiLaziness(input)` with clean TypeScript interfaces (`CodeAntiLazinessInput`, `CodeAntiLazinessViolation`, `CodeAntiLazinessResult`):
     - Input:
       - `changedFiles: readonly string[]` (repo-relative paths modified/added/deleted between `baseSha..headSha`)
       - `declaredTargetPaths?: readonly string[]` (from OpenSpec `## Target Paths`, normalizing trailing `(new)` annotations and leading `./` or `/`)
       - `enforceTargetPathCoverage?: boolean` (default `true` when `declaredTargetPaths` has entries)
       - `requireTestsForSourceChanges?: boolean` (default `true`)
     - **Gate 1 — Target Path Coverage (`MISSING_TARGET_PATH`)**:
       - For every declared target path (excluding `openspec/**` and `docs/**` documentation-only paths when checking code coverage? No: check **every** declared concrete file or directory prefix in `declaredTargetPaths`!):
         - If the declared path is a directory prefix (ends with `/`) or glob (`*`), verify at least one file in `changedFiles` matches it;
         - If the declared path is a specific file (e.g., `packages/forge/src/index.ts` or `apps/worker/src/anti-laziness.test.ts`), verify that exact file appears in `changedFiles`.
         - Report a `MISSING_TARGET_PATH` violation for every untouched declared target path!
     - **Gate 2 — Mandatory Test-Delta (`MISSING_TEST_DELTA`)**:
       - Classify changed files into production source files (e.g., `*.ts`, `*.tsx`, `*.js`, `*.mjs`, `*.cjs`, `*.py`, `*.go`, `*.rs` excluding `*.test.*`, `*.spec.*`, `*_test.*`, `*.d.ts`, `openspec/**`, `docs/**`, `*.md`, `*.yaml`, `*.yml`, `*.json`) vs test files (`*.test.*`, `*.spec.*`, `*_test.*`, `__tests__/**`, `tests/**`).
       - When `requireTestsForSourceChanges !== false`, if at least one production source file changed AND **zero** test files changed (and `changedFiles` is non-empty), report a `MISSING_TEST_DELTA` violation!
       - Pure docs/YAML/OpenSpec/config changes (0 production source files modified) pass Gate 2 cleanly without falsely requiring test files.
     - **Gate 3 — Non-Empty Implementation (`EMPTY_CANDIDATE_DIFF`)**:
       - If `changedFiles.length === 0`, report `EMPTY_CANDIDATE_DIFF`.
2. **Wire offline Anti-Laziness gates into `apps/worker/src/index.ts` (`verify` script execution path)**:
   - In the standard offline `script` verification block (after `evaluateDiffPolicy` succeeds and before/alongside running `task.input.commands`), when the run is NOT `compose-demo` and NOT `role === 'lint_spec'`:
     - Extract `declaredTargetPaths` from `task.input.targetPaths` or by reading `openspec/changes/${run.specChangeKey}/proposal.md` inside `verifyDir` (via `parseTargetPathsFromProposal`).
     - Run `evaluateCodeAntiLaziness({ changedFiles, declaredTargetPaths, requireTestsForSourceChanges: true })` ONLY when `declaredTargetPaths.length > 0` or `changedFiles.length > 0` (skip for synthetic runs without an OpenSpec file if `task.input.targetPaths` is absent AND `changedFiles` has no source files, preserving 100% compatibility with existing `verify-fault-gates-live` & `compose-demo`!). Specifically:
       - If `declaredTargetPaths.length > 0`, run full `evaluateCodeAntiLaziness({ changedFiles, declaredTargetPaths })`.
       - If `declaredTargetPaths.length === 0` (e.g., minimal synthetic test fixture without `## Target Paths`), still enforce `EMPTY_CANDIDATE_DIFF` only when `task.input.enforceAntiLaziness === true` so existing minimal worker unit/fault-gate fixtures keep passing with zero regressions!
     - If `antiLaziness.allowed === false`: fail the `verify` task (`status: 'failed'`, `exitCode: 1`, `failureCode: 'anti_laziness_gate_failed'`) with clear human- and agent-readable violation details in `output.logs` & `output.antiLaziness` so the bounded `failure_loop` automatically triggers `g1 -> g2` incremental rework with the exact missing target paths / missing test files!
3. **Comprehensive tests in `packages/sandbox/src/diff-policy.test.ts` and `apps/worker/src/anti-laziness.test.ts`**:
   - Unit tests in `packages/sandbox/src/diff-policy.test.ts` covering:
     - Missing exact target path (`028a`-style shortcut) -> rejected with `MISSING_TARGET_PATH`.
     - Directory prefix & glob target paths (`packages/forge/src/`, `apps/web/src/*.ts`) -> satisfied when matching files changed, rejected when untouched.
     - `(new)` suffix normalization in `declaredTargetPaths`.
     - Production source modified with 0 test files changed (`030b`-style shortcut) -> rejected with `MISSING_TEST_DELTA`.
     - Docs/config-only change (e.g., `README.md`, `CHANGELOG.md`) -> passes without requiring test files.
     - Empty diff -> rejected with `EMPTY_CANDIDATE_DIFF`.
     - Full compliant candidate (all target paths + test file) -> allowed.
   - Worker integration test in `apps/worker/src/anti-laziness.test.ts` verifying an offline `verify` task rejects a 0-test / missing-target-path candidate bundle with `failureCode: 'anti_laziness_gate_failed'` and actionable logs for `g2` rework, while approving a complete candidate with tests.

## Acceptance Criteria

1. `packages/sandbox` exports `evaluateCodeAntiLaziness` enforcing Target Path Coverage (`MISSING_TARGET_PATH`), Mandatory Test-Delta (`MISSING_TEST_DELTA`), and Non-Empty Diff (`EMPTY_CANDIDATE_DIFF`), while allowing docs/config-only PRs without false positives.
2. `apps/worker/src/index.ts` executes `evaluateCodeAntiLaziness` during offline verification when `declaredTargetPaths` are present (from `task.input.targetPaths` or `openspec/changes/<key>/proposal.md`), rejecting lazy candidates with `failureCode: 'anti_laziness_gate_failed'` and structured rework logs without breaking `compose-demo` or existing fault-gate fixtures.
3. Comprehensive unit and worker tests pass in `packages/sandbox/src/diff-policy.test.ts` and `apps/worker/src/anti-laziness.test.ts`.
4. `pnpm build`, `pnpm typecheck`, `pnpm --filter @aidevos-open/sandbox test`, and `pnpm --filter @aidevos-open/worker test` pass cleanly.

## Target Paths

- `packages/sandbox/src/diff-policy.ts`
- `packages/sandbox/src/diff-policy.test.ts`
- `apps/worker/src/index.ts`
- `apps/worker/src/anti-laziness.test.ts`

## Verification Commands

- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/sandbox test`
- `pnpm --filter @aidevos-open/worker test`
