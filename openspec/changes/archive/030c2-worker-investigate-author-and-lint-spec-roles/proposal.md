# Proposal: Worker `investigate`, `author_spec`, and Offline `lint_spec` Role Execution (Wave 7C-3b)

## Why
With `0003_issue_intake.sql` (`029a`), all 4 Forge adapters (`029b1`/`029b2`), `@aidevos-open/issue-intake` (`030a1`/`030a2`), the 6 Anti-Slop gates (`030b`), Control Plane Issue Intake API (`030c1`), and Fleet Console Issue Pipeline UI (`030d`) all merged, `apps/worker` now needs role-aware task execution for `investigate`, `author_spec`, and offline `lint_spec` so `spec_authoring` SOP runs execute safely inside zero-secret sandboxes.

## What Changes
- **Role-Aware Worker Execution (`apps/worker/src/index.ts`)**:
  - Support `task.input.role === 'investigate'` (read-only `:ro` `gateway-only` agent sandbox, respecting `task.input.skipHydrate === true` to skip npm hydration cleanly):
    - Mount/stage untrusted `issueSnapshot` (when provided in `task.input`) as read-only JSON data (never interpolated blindly as trusted shell commands) and build the mission prompt using `buildInvestigatePrompt` from `@aidevos-open/issue-intake`.
    - Parse structured `TriageReport` JSON output from agent stdout (`parseTriageReportOutput`, failing closed cleanly on malformed output) and return it in `tasks.output` + `artifacts_evidence` without pushing any code commit.
  - Support `task.input.role === 'author_spec'` (path-locked agent sandbox writing strictly under `openspec/changes/${reservedChangeKey}/**`):
    - Respect `task.input.skipHydrate === true` when set; build mission prompt using `buildAuthorSpecPrompt` from `@aidevos-open/issue-intake` incorporating upstream `investigate` output and `previousFailureFeedback` (plus `034` incremental `g1 -> g2` candidate restoration!).
    - Commit strictly candidate spec changes, bundle, and compute canonical `(headSha, diffSha)`.
  - Support `task.input.role === 'lint_spec'` (offline `network: 'none'`, `:ro`, `skipHydrate: true` verification):
    - Run `git diff --raw -z <baseSha>..<headSha>` on the candidate checkout and execute `evaluateSpecSlopGates` from `@aidevos-open/openspec` covering all 6 deterministic Anti-Slop & Security gates.
    - Fail closed (non-zero verification failure + structured per-gate violation report fed back into `g2` rework) whenever `report.passed !== true`.
- **Unit Tests (`apps/worker/src/issue-roles.test.ts`)**:
  - Add thorough Vitest unit tests covering:
    1. `parseTriageReportOutput` (valid JSON, fenced JSON, malformed/fail-closed rejection).
    2. `executeLintSpecVerification` passing a clean grounded `bugfix` OpenSpec candidate and failing closed on out-of-scope edits, symlinks/executables, parroted body, or unsafe commands.
    3. `skipHydrate: true` behavior and `readOnlyWorkspace: true` enforcement for `role: 'investigate'`.

## Target Paths
- `apps/worker/src/`

## Acceptance Criteria
- Worker handles `role: 'investigate'` (`readOnlyWorkspace: true`, zero code commits, structured `TriageReport`), `role: 'author_spec'` (path-locked spec authoring), and `role: 'lint_spec'` (offline 6-gate `evaluateSpecSlopGates`, fail-closed on any violation).
- `skipHydrate: true` skips container dependency hydration cleanly.
- All unit tests in `apps/worker` pass cleanly.

## Verification Commands
- `pnpm build`
- `pnpm --filter @aidevos-open/worker typecheck`
- `pnpm --filter @aidevos-open/worker test`
