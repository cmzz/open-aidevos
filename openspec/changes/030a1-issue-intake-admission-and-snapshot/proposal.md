# Proposal: `@aidevos-open/issue-intake` Admission Guard & Untrusted Snapshot Builder (Wave 7C-2a)

## Why
Before upstream Issue webhooks trigger any sandbox investigation or OpenSpec authoring (`030c`), `packages/issue-intake` needs two fail-closed security modules:
1. `admission.ts`: Maintainer-only trigger authorization verifying live actor repository permissions via `GitForgeAdapter.readActorAccess()` (rejecting bots, apps, unprivileged users, unsolicited `issue_opened` events, and duplicate active intakes).
2. `snapshot.ts`: Bounded, sanitized untrusted-input snapshotting (30-comment / 64 KiB caps, hidden HTML comment neutralization/flagging, secret pattern redaction, zero external URL fetching, SHA-256 `snapshotSha`).

## What Changes
- **`packages/issue-intake/src/admission.ts`**:
  - Export `evaluateIssueIntakeAdmission(input)` accepting a normalized `ForgeEvent`, `RepoRef`, `adapter: Pick<GitForgeAdapter, 'readActorAccess'>`, and `hasActiveSpecAuthoringRun?: boolean`.
  - Recognize ONLY explicit maintainer triggers:
    - `issue_labeled` with `labelName` in `['aidevos/triage', 'aidevos/spec', 'aidevos/auto-impl']`
    - `issue_comment_created` with command line `/aidevos triage` or `/aidevos spec` (case-insensitive, trimmed line match)
  - Reject `issue_opened` by default (`reason: 'unsolicited_issue_opened'`) unless `allowAutoTriageOnOpen === true`.
  - Call `adapter.readActorAccess(repo, event.actor)` and fail closed unless `access.actorType === 'human'` and `access.permission` is in `['admin', 'maintain', 'write']` (never trusting `[bot]` or `app` actors).
  - Fail closed when `hasActiveSpecAuthoringRun === true` (`reason: 'active_spec_authoring_run_exists'`).
  - Return structured `{ allowed, action?: 'triage' | 'author_spec' | 'request_auto_impl', reason, actorAccess? }`.
- **`packages/issue-intake/src/snapshot.ts`**:
  - Export `buildUntrustedIssueSnapshot(input: { issue: ForgeIssue; comments: readonly ForgeIssueComment[]; maxComments?: number; maxBytes?: number })` returning `{ issueNumber, title, body, comments, hiddenCommentsStripped, secretsRedacted, truncated, byteLength, snapshotSha }`.
  - Cap at `maxComments` (default `30`, keeping most recent comments) and `maxBytes` (default `65536` UTF-8 bytes).
  - Strip hidden HTML comments (`<!-- ... -->`) while flagging `hiddenCommentsStripped: true`.
  - Redact common secret tokens (`ghp_[A-Za-z0-9_]+`, `github_pat_[A-Za-z0-9_]+`, `glpat-[A-Za-z0-9_-]+`, `sk-[A-Za-z0-9_-]+`, `Bearer\s+[A-Za-z0-9._-]+`) with `[REDACTED]` while flagging `secretsRedacted: true`.
  - Compute deterministic SHA-256 `snapshotSha` over canonical JSON of the sanitized snapshot.
- **Exports & Tests (`packages/issue-intake/src/index.ts`, `packages/issue-intake/src/admission-snapshot.test.ts`)**:
  - Re-export `admission.ts` and `snapshot.ts` from `packages/issue-intake/src/index.ts`.
  - Add thorough Vitest unit tests covering all fail-closed admission rules and snapshot caps/redaction/HTML-comment stripping/determinism.

## Target Paths
- `packages/issue-intake/src/admission.ts`
- `packages/issue-intake/src/snapshot.ts`
- `packages/issue-intake/src/index.ts`
- `packages/issue-intake/src/admission-snapshot.test.ts`

## Acceptance Criteria
- Unprivileged users, bots, apps, unsolicited `issue_opened`, and duplicate active runs fail closed with explicit reasons; verified human maintainers triggering `aidevos/triage`, `aidevos/spec`, `/aidevos triage`, `/aidevos spec`, or `aidevos/auto-impl` are admitted with exact action classification.
- Snapshot builder enforces 30-comment / 64 KiB caps, neutralizes hidden HTML comments, redacts secret tokens, and computes deterministic `snapshotSha`.
- `pnpm build`, `pnpm --filter @aidevos-open/issue-intake typecheck`, and `pnpm --filter @aidevos-open/issue-intake test` pass cleanly.

## Verification Commands
- `pnpm build`
- `pnpm --filter @aidevos-open/issue-intake typecheck`
- `pnpm --filter @aidevos-open/issue-intake test`
