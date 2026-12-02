# OpenSpec Change: 038a-spec-authoring-lifecycle-engine

## Why

Phase D (`028`–`032`) implemented the `issue_intakes` schema, multi-forge adapters (`GitHub`, `Gitea`, `GitLab`), `@aidevos-open/issue-intake`, and worker roles (`investigate`, `author_spec`, `lint_spec`), but Control Plane lacks:
1. Optional `draft?: boolean` forwarding in `TrustedEvidenceAndPublisher.publishIdempotently(...)`.
2. A focused, well-tested lifecycle engine module (`apps/control-plane/src/spec-authoring-lifecycle.ts`) that captures sanitized issue snapshots, enriches `/api/v1/worker/claim` payloads for `spec_authoring` runs, and executes Control Plane `system` nodes (`post_triage` and `publish_spec_pr`) safely and fail-closed.

Building this module standalone (before wiring it into `app.ts` in `038b`) keeps the scope crisp, cleanly modular, and fast to verify.

## What Changes

1. **Draft PR support in `apps/control-plane/src/publisher-service.ts`**:
   - Add optional `draft?: boolean` to `TrustedEvidenceAndPublisher.publishIdempotently(input)` and forward `draft: input.draft` to `input.adapter.upsertReview(...)`.
   - Preserve all existing fail-closed checks (`verifyReleaseEligibility`, candidate ref drift check, post-upsert `review.headSha === input.expectedHeadSha` check, attestation signature check).
2. **New standalone module `apps/control-plane/src/spec-authoring-lifecycle.ts`**:
   - **`captureSanitizedIssueSnapshot(input)`**:
     - Given `{ intake, project, adapter }`: if `intake.metadata?.issueSnapshot` already exists, return it; otherwise if `intake.sourceKind === 'forge_issue'` and `adapter.readIssue` exists, read the issue and optional `adapter.listIssueComments`, build a sanitized snapshot via `buildIssueSnapshot(...)` from `@aidevos-open/issue-intake`; on missing method or error, return a minimal sanitized fallback `{ issueNumber: intake.issueNumber, title: intake.title, issueUrl: intake.issueUrl ?? '', body: '', labels: [], comments: [] }`.
   - **`enrichSpecAuthoringClaimContext(input)`**:
     - Given `{ claimed, intake, evidence, existingChangeKeys }`: resolves `issueSnapshot` (from `intake.metadata.issueSnapshot` or minimal fallback), resolves `triageReport` (from `evidence` matching `slot === 'review-investigate'` with `payload.triageReport` or `intake.metadata.triageReport`), returns `{ issueSnapshot, triageReport, upstreamOutputs: triageReport ? { investigate: triageReport } : undefined, existingChangeKeysForLint }` (excluding `claimed.run.specChangeKey` from `existingChangeKeysForLint`).
   - **`executeSpecAuthoringSystemTask(input)`**:
     - Handles ready `system` tasks on `spec_authoring` runs (`post_triage` and `publish_spec_pr`) using injected dependencies (`orchestrator`, `publisher`, `issueIntakeRepository`, `adapter`, `project`, `detail`, `completedTaskOutput`, `appendAudit`, `emitOrgEvent`):
     - **`post_triage`**:
       - Claims the ready `post_triage` task atomically via `orchestrator.claimSpecificSystemTask(...)`. If claim returns `null`, returns `{ handled: false }`.
       - Extracts `triageReport` (from `completedTaskOutput?.triageReport`, `review-investigate` evidence, or `intake.metadata.triageReport`). If missing, fails closed (`completeTask` with `status: 'failed'`, `failureCode: 'missing_triage_report'`).
       - Renders card via `renderTriageCard(triageReport)` and marker via `triageMarkerKey(intake.issueNumber)` from `@aidevos-open/issue-intake`.
       - If `intake.sourceKind === 'forge_issue'` and `adapter.upsertIssueComment` exists, calls `adapter.upsertIssueComment(repo, intake.issueNumber, { marker, body })` and captures `triageCommentId`.
       - Persists `triageCommentId` and `metadata.triageReport` via `issueIntakeRepository.updateTriageState(...)` and emits audit event `issue_triage_card_posted`.
       - Checks `shouldHardStopBeforeAuthoring(triageReport)`:
         - If true: transitions `intake.phase` → `'awaiting_clarification'` (when not already `'awaiting_clarification'`), completes `post_triage` with `status: 'failed'`, `failureCode: 'triage_hard_stop_clarification_required'`, appends audit event `issue_triage_hard_stopped`, and returns `{ handled: true, action: 'hard_stopped' }` (never unlocking `author_spec`).
         - Else if `intake.phase === 'spec_authoring'`: completes `post_triage` with `status: 'succeeded'`, unlocking `author_spec`, and returns `{ handled: true, action: 'unlocked_author_spec' }`.
         - Else (`intake.phase === 'triage_queued'`): transitions `intake.phase` → `'triage_posted'`, completes `post_triage` with `status: 'failed'`, `failureCode: 'awaiting_author_spec_authorization'`, and returns `{ handled: true, action: 'triage_posted' }` (never unlocking `author_spec`).
     - **`publish_spec_pr`**:
       - Claims the ready `publish_spec_pr` task atomically via `orchestrator.claimSpecificSystemTask(...)`. If claim returns `null`, returns `{ handled: false }`.
       - Fail-closed gate validation: verifies `detail.run.headSha`, `detail.run.diffSha`, candidate evidence (`kind === 'candidate'`, matching `headSha` & `diffSha`, non-empty `objectUri`), and `verify_spec` evidence (`kind === 'verification'`, `slot === 'verify-verify_spec'`, `exitCode === 0`, matching `headSha` & `diffSha`). On any failure, completes `publish_spec_pr` with `status: 'failed'`, `failureCode: 'spec_pr_publish_precondition_failed'` and aborts without calling Forge.
       - Signs attestation via `publisher.signAndStoreAttestation(...)` with `specChangeKey: intake.reservedChangeKey`, `approvalEvidenceIds: []`, and `gateReports` from `verify_spec`.
       - Calls `publisher.publishIdempotently(...)` with `draft: true`, `requireHumanApproval: false`, `title: \`spec(${intake.reservedChangeKey}): ${intake.title}\``, `specChangeKey: intake.reservedChangeKey`, `sourceSha: detail.run.baseSha`, `sourceRef: \`refs/heads/aidevos/spec/${intake.reservedChangeKey}/g${detail.run.generation}\``.
       - Updates `issue_intakes` metadata with `{ authoringReviewId: pullRequest.externalId, authoringHeadSha: detail.run.headSha, specPrUrl: pullRequest.url, specPr: { reviewId: pullRequest.externalId, externalId: pullRequest.externalId, url: pullRequest.url, headSha: detail.run.headSha, generation: detail.run.generation } }` and transitions `phase` → `'spec_pr_open'`.
       - Best-effort updates Forge issue Triage Card comment appending the Draft Spec PR URL when `adapter.upsertIssueComment` and `triageReport` exist.
       - Completes `publish_spec_pr` with `status: 'succeeded'`, emits `spec_pr_published` audit event, and returns `{ handled: true, action: 'spec_pr_published', pullRequest }`.
3. **Comprehensive tests in `apps/control-plane/src/spec-authoring-lifecycle.test.ts`**:
   - Test `publishIdempotently` forwards `draft: true` to `adapter.upsertReview`.
   - Test `captureSanitizedIssueSnapshot` (live adapter read + sanitized fallback).
   - Test `enrichSpecAuthoringClaimContext` (attaches `issueSnapshot`, `triageReport`, `upstreamOutputs.investigate`, and filtered `existingChangeKeysForLint`).
   - Test `executeSpecAuthoringSystemTask` for:
     - `post_triage` authorized (`phase === 'spec_authoring'`, `HIGH` confidence) → upserts Triage Card & unlocks `author_spec`.
     - `post_triage` hard-stop (`confidence: 'LOW'` or `classification: 'question'`) → transitions to `awaiting_clarification`, blocks `author_spec`.
     - `post_triage` triage-only (`phase === 'triage_queued'`) → transitions to `triage_posted`, blocks `author_spec`.
     - `publish_spec_pr` happy path → signs attestation, calls `upsertReview` with `draft: true`, transitions intake to `spec_pr_open` with `authoringReviewId` & `authoringHeadSha`, completes `publish_spec_pr` (`succeeded`).
     - `publish_spec_pr` fail-closed when `verify-verify_spec` evidence is missing or has mismatched `headSha`/`diffSha` → 0 Forge writes.

## Acceptance Criteria

1. `TrustedEvidenceAndPublisher.publishIdempotently` accepts optional `draft?: boolean` and forwards it to `adapter.upsertReview`, while keeping all fail-closed release checks intact.
2. `apps/control-plane/src/spec-authoring-lifecycle.ts` exports `captureSanitizedIssueSnapshot`, `enrichSpecAuthoringClaimContext`, and `executeSpecAuthoringSystemTask` with clean TypeScript types and zero hand-waved `any` casts on security boundaries.
3. All unit/integration test cases in `apps/control-plane/src/spec-authoring-lifecycle.test.ts` pass deterministically.
4. `pnpm build`, `pnpm typecheck`, and `pnpm --filter @aidevos-open/control-plane test` pass with exit code 0.

## Target Paths

- `apps/control-plane/src/publisher-service.ts`
- `apps/control-plane/src/spec-authoring-lifecycle.ts`
- `apps/control-plane/src/spec-authoring-lifecycle.test.ts`

## Verification Commands

- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/control-plane test`
