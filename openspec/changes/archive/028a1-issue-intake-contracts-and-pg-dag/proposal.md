# Proposal: Issue Intake Contracts & Multi-Stage Postgres failure_loop (Wave 7A-1a)

## Why
Before introducing upstream `Issue -> Investigation -> OpenSpec -> Draft Spec PR` workflows (`029`–`032`), two foundational contract and Postgres scheduler prerequisites must be fixed cleanly:
1. `SopNodeSchema` needs typed `role` and `skipHydrate` fields, `SandboxStartInput` needs explicit `readOnlyWorkspace?: boolean`, and `packages/db` needs a shared `classifyFailureCode` helper from `@aidevos-open/contracts` (without importing `@aidevos-open/orchestration`).
2. `PgOrchestrationRepository.completeTaskFenced` currently resets **all** tasks in a run on `failure_loop` instead of only downstream tasks reachable from `loopEdge.to_task` (deadlocking multi-stage DAGs like `investigate -> author_spec -> lint_spec -> failure_loop -> author_spec`), and does not fail-fast on `policy_denied`.

## What Changes
- **Contracts (`packages/contracts/src/index.ts`)**:
  - Extend `SopNodeSchema` with optional `role?: 'investigate' | 'repro' | 'author_spec' | 'lint_spec' | 'implement' | 'verify' | 'cross_review'` and `skipHydrate?: boolean`.
  - Add optional `readOnlyWorkspace?: boolean` to the existing `SandboxStartInput` (or `SandboxStartSpec` / `SandboxProvider.start` input interface — inspect `packages/contracts/src/index.ts` and extend the existing interface in place, never creating a duplicate stub).
  - Export a pure `classifyFailureCode(code?: string): FailureClass` helper in `packages/contracts/src/index.ts` classifying `policy_denied`, `approval_required`, retryable infra errors, and `verification_failed`.
- **Multi-Stage Postgres `failure_loop` (`packages/db/src/orchestration-repo.ts`)**:
  - In `completeTaskFenced`, compute downstream reachable task IDs via BFS/DFS over `task_edges (kind = 'success')` starting from `loopEdge.to_task`.
  - Reset ONLY tasks in `reachableIds` (`state = CASE WHEN id = $toTask THEN 'ready' ELSE 'waiting' END`, `generation = nextGen`, `attempt_no = 0`, clearing lease fields), leaving upstream completed tasks (such as `investigate`) in `succeeded`.
  - Classify `input.failureCode` via `classifyFailureCode` from `@aidevos-open/contracts` before taking a `failure_loop`; if `'policy_denied'`, transition the run directly to `'failed'` without decrementing `rework_left`.
- **Tests (`packages/db/src/`)**:
  - Add unit tests verifying downstream-only reachability calculation / `completeTaskFenced` SQL reset scope and `policy_denied` fail-fast behavior.

## Target Paths
- `packages/contracts/src/`
- `packages/db/src/`

## Acceptance Criteria
- `SopNodeSchema` accepts `role` and `skipHydrate`; existing sandbox start input interface accepts `readOnlyWorkspace?: boolean`; `classifyFailureCode` is exported from `@aidevos-open/contracts`.
- `PgOrchestrationRepository.completeTaskFenced` resets only tasks reachable via `success` edges from `loopEdge.to_task` (preserving upstream `succeeded` tasks) and fails fast on `policy_denied` without consuming `rework_left`.
- Unit tests in `packages/db/src/` pass cleanly.

## Verification Commands
- `pnpm --filter @aidevos-open/contracts build`
- `pnpm --filter @aidevos-open/db build`
- `pnpm --filter @aidevos-open/db typecheck`
- `pnpm --filter @aidevos-open/db test`
