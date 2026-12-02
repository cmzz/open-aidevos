# Proposal: Six Deterministic Offline Anti-Slop Gates for AI-Authored OpenSpecs (Wave 7C-1)

## Why
Before allowing AI agents to author Draft OpenSpec PRs from upstream Issues (`030`), `aidevos-open` must enforce deterministic, offline (`--network=none`) Anti-Slop & Security gates inside `packages/openspec` so vague, parroted, ungrounded, oversized, or command-injecting OpenSpecs fail closed before any Draft Spec PR is opened.

## What Changes
- **New Pure Verifier Module (`packages/openspec/src/spec-slop-guard.ts`, exported via `packages/openspec/src/index.ts`)**:
  - Export `evaluateSpecSlopGates(input: SpecSlopGuardInput): SpecSlopGuardReport` implementing all 6 deterministic gates:
    1. **Spec-Only Diff & File Mode Guard**: Validate `rawDiffZ` (`git diff --raw -z` records) so every changed path matches `openspec/changes/${reservedChangeKey}/(.openspec.yaml|proposal.md|design.md|tasks.md|specs/*/spec.md)` with file mode `100644` (rejecting symlinks `120000`, gitlinks `160000`, executables `100755`, renames outside scope, or any code file edits).
    2. **Citation & Path Grounding**: Verify every declared `targetPath` (allowing `(new)` suffixed paths when their parent directory exists in `repoRoot`) and every `path/to/file.ext:line` citation in `proposal.md`/`design.md` exists in `repoRoot` (and line number <= file line count).
    3. **Anti-Parrot & Root-Cause Check**: Compute token 4-gram Jaccard/overlap similarity between `proposal.md` and `rawIssueBody` and reject if `>= 0.70`; require a non-empty `## Root Cause` section for `profile === 'bugfix'` or `## Architecture Impact` section for `profile === 'feature'`.
    4. **Testable Criteria Check**: Run `scanOpenSpecChangesFromDir` + `lintOpenSpec`, require at least one H3 `### Scenario:` with both `- WHEN` and `- THEN`, and reject tautological filler phrases (`resolve issue #`, `fix the bug`, `make it work`).
    5. **Blast-Radius & Dedup Guard**: Enforce `targetPaths.length <= 15` (configurable `maxTargetPaths`), cap unrelated top-level directories (`<= 5`), and reject if `reservedChangeKey` collides with any active `existingChangeKeys`.
    6. **Invariant & Trusted Command Allowlist Guard**: Reject forbidden commercialization/sandbox-secret terms (`stripe`, `pricing page`, `wechat pay`, `alipay`, `docker.sock` inside sandbox, `DATABASE_URL` inside sandbox) and validate every `verificationCommand` via `validateVerificationCommands(commands, allowedVerificationCommandPrefixes)`.
- **Unit Tests (`packages/openspec/src/spec-slop-guard.test.ts`)**:
  - Add comprehensive unit tests covering a clean passing `bugfix` & `feature` OpenSpec and fail-closed rejection for each of the 6 gates.

## Target Paths
- `packages/openspec/src/spec-slop-guard.ts`
- `packages/openspec/src/spec-slop-guard.test.ts`
- `packages/openspec/src/index.ts`

## Acceptance Criteria
- `evaluateSpecSlopGates` is exported from `@aidevos-open/openspec` and returns structured per-gate pass/fail results (`gates`, `passed`, `violations`).
- All 6 gates fail closed on real violation cases and pass cleanly on grounded, well-formed OpenSpecs.
- All tests in `packages/openspec` pass cleanly.

## Verification Commands
- `pnpm --filter @aidevos-open/contracts build`
- `pnpm --filter @aidevos-open/openspec build`
- `pnpm --filter @aidevos-open/openspec typecheck`
- `pnpm --filter @aidevos-open/openspec test`
