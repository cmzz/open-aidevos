# OpenSpec Change: 048a-worker-repro-probe-and-spec-cross-review

## Why

Phase D's Issue-to-Spec pipeline currently supports read-only `investigate`, path-locked `author_spec`, and 6 deterministic offline Anti-Slop gates in `lint_spec`. Two remaining Phase D hardening capabilities make bugfix specs and high-stakes spec PRs dramatically stronger:

1. **Optional Offline Bug Reproduction Probe (`role: 'repro'`, `expectFailure: true`)**: Before investing spec-authoring budget on a reported bug, teams need an opt-in offline `--network=none` `:ro` script step that runs a reproduction command against `baseSha` and **proves the bug actually reproduces** (non-zero exit code without timeout = pass; exit 0 or timeout = fail closed with `repro_did_not_fail`).
2. **7th Anti-Slop Gate (`spec-cross-review`)**: High-stakes Issue-to-Spec runs benefit from an optional heterogeneous adversarial spec review gate (`spec_cross_review`) that audits the authored OpenSpec (`proposal.md`, `design.md`, `tasks.md`, `specs/**`) against `AGENTS.md` and the untrusted issue snapshot, rejecting weak/ambiguous specs or same-model author/reviewer pairings fail-closed.

## What Changes

1. **Workflow Node Contract (`packages/contracts/src/index.ts`)**:
   - Add optional `expectFailure: z.boolean().optional()` to `SopNodeSchema` (preserving full backward compatibility with all existing templates).
2. **7th Anti-Slop Gate (`packages/openspec/src/spec-slop-guard.ts`)**:
   - Extend `SpecSlopGateNumber` to `1 | 2 | 3 | 4 | 5 | 6 | 7` and `SpecSlopGateKey` to include `'spec-cross-review'`.
   - Add optional `specCrossReview?: { passed: boolean; verdict?: 'approve' | 'request_changes'; summary?: string; blockerReasons?: readonly string[]; authorModel?: string; reviewerModel?: string }` to `SpecSlopGuardInput`.
   - When `specCrossReview` is omitted, preserve the exact 6-gate output (`gates.length === 6`) so all existing callers and tests stay 100% unchanged.
   - When `specCrossReview` is provided, append Gate 7 (`gate: 7, key: 'spec-cross-review'`) and fail closed:
     - Emit `SPEC_CROSS_REVIEW_SAME_MODEL` if both `authorModel` and `reviewerModel` are non-empty and normalize to the same model string (trimmed lowercase).
     - Emit `SPEC_CROSS_REVIEW_REJECTED` if `!specCrossReview.passed` or `specCrossReview.verdict === 'request_changes'` (attaching `summary` / `blockerReasons` to the violation message).
3. **Worker Repro Probe & Spec Cross-Review Helpers (`apps/worker/src/issue-roles.ts` and `apps/worker/src/index.ts`)**:
   - In `apps/worker/src/issue-roles.ts`:
     - Export `evaluateReproProbeResult(input: { exitCode: number | null; timedOut: boolean; expectFailure?: boolean }): { passed: boolean; reproVerified: boolean; failureCode?: string; reason: string }`:
       - When `expectFailure` is true: `passed = !timedOut && exitCode !== null && exitCode !== 0`; `reproVerified = passed`; failure code is `'repro_timed_out'` on timeout or `'repro_did_not_fail'` when `exitCode === 0` or `exitCode === null`.
       - When `expectFailure` is false/undefined: standard `passed = !timedOut && exitCode === 0`, `reproVerified = false`.
     - Export `buildSpecCrossReviewPrompt(input: { reservedChangeKey: string; baseSha: string; proposalMarkdown: string; designMarkdown?: string; tasksMarkdown?: string; agentsMarkdown: string; rawIssueBody: string })` and `parseSpecCrossReviewOutput(output: string)` (reverse-order fenced/balanced JSON extraction requiring `verdict: 'approve' | 'request_changes'`, `summary: string`, optional `blockerReasons: string[]`, failing closed on malformed output).
   - In `apps/worker/src/index.ts`:
     - Add `expectFailure?: boolean` to `ClaimedPayload['task']['input']`.
     - In the `task.kind === 'script'` handler, handle `task.input.role === 'repro'`:
       - Clone repo at `run.baseSha` into a read-only workspace (`makeTreeMode(reproDir, false)`), start an offline `--network=none`, `readOnlyWorkspace: true` sandbox (zero secrets!) running `task.input.commands`, observe result, evaluate via `evaluateReproProbeResult({ exitCode, timedOut, expectFailure: task.input.expectFailure ?? true })`, and complete the task with `status: evaluation.passed ? 'succeeded' : 'failed'`, `failureCode: evaluation.failureCode`, and `output: { reproVerified: evaluation.reproVerified, expectedFailure: task.input.expectFailure ?? true, exitCode, timedOut, commands, logs }`.
4. **Opt-in Bug Repro Workflow Template (`templates/workflows/issue-triage-to-spec-bug-repro.yaml`)**:
   - Add a new opt-in template `slug: issue-triage-to-spec-bug-repro` (leaving `issue-triage-to-spec-bug.yaml` untouched for backward compatibility) with `investigate -> repro (kind: script, role: repro, expectFailure: true, network: none, readOnly: true, skipHydrate: true) -> post_triage -> author_spec -> verify_spec -> publish_spec_pr`.
5. **Comprehensive Tests (`packages/openspec/src/spec-slop-guard.test.ts` and `apps/worker/src/repro-and-spec-review.test.ts`)**:
   - Test Gate 7 pass, Gate 7 rejection on `request_changes`, Gate 7 rejection on identical `authorModel`/`reviewerModel`, and 6-gate backward compatibility when `specCrossReview` is omitted.
   - Test `runWorkerOnce` on `role: 'repro'` with `FakeSandboxProvider`: verifies offline `network: 'none'` + `readOnlyWorkspace: true`, proves non-zero exit passes with `reproVerified: true`, proves exit 0 fails closed with `failureCode: 'repro_did_not_fail'`, and proves timeout fails closed with `failureCode: 'repro_timed_out'`.
   - Test `buildSpecCrossReviewPrompt`, `parseSpecCrossReviewOutput`, and `WorkflowDefinitionSchema.parse(...)` on `templates/workflows/issue-triage-to-spec-bug-repro.yaml`.

## Acceptance Criteria

1. `SopNodeSchema` accepts optional `expectFailure?: boolean` without breaking any existing workflow templates.
2. `evaluateSpecSlopGates` supports optional Gate 7 (`spec-cross-review`) failing closed on `request_changes`, `!passed`, or identical `authorModel`/`reviewerModel`, while keeping exact 6-gate output when omitted.
3. Worker `role: 'repro'` executes strictly offline (`network: 'none'`, `readOnlyWorkspace: true`) against `run.baseSha`, succeeds on non-zero non-timeout exit when `expectFailure: true`, and fails closed with `repro_did_not_fail` on exit 0 or `repro_timed_out` on timeout.
4. `templates/workflows/issue-triage-to-spec-bug-repro.yaml` validates cleanly against `WorkflowDefinitionSchema`, and `issue-triage-to-spec-bug.yaml` remains unchanged.
5. `pnpm build`, `pnpm typecheck`, `pnpm --filter @aidevos-open/openspec test`, and `pnpm --filter @aidevos-open/worker test` all pass cleanly.

## Target Paths

- `packages/contracts/src/index.ts`
- `packages/openspec/src/spec-slop-guard.ts`
- `packages/openspec/src/spec-slop-guard.test.ts`
- `apps/worker/src/issue-roles.ts`
- `apps/worker/src/index.ts`
- `templates/workflows/issue-triage-to-spec-bug-repro.yaml` (new)
- `apps/worker/src/repro-and-spec-review.test.ts` (new)

## Verification Commands

- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/openspec test`
- `pnpm --filter @aidevos-open/worker test`
