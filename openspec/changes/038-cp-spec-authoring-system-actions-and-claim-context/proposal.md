# OpenSpec Change: 038-cp-spec-authoring-system-actions-and-claim-context

## Why

Phase D (`028`–`032`) implemented the 13-table Postgres schema (`issue_intakes`), multi-forge Issue/Comment/Review adapters (`GitHub`, `Gitea`, `GitLab`), `@aidevos-open/issue-intake` (admission, snapshots, triage cards, clarification, supersession, landing proof), the worker roles (`investigate`, `author_spec`, `lint_spec`), and the Fleet Console Issue Pipeline UI.

However, auditing live end-to-end execution of `spec_authoring` runs (`issue-triage-to-spec-bug` / `issue-triage-to-spec-feature`) revealed four concrete Control Plane wiring gaps that prevent a real Forge Issue from executing autonomously through `investigate -> post_triage -> author_spec -> verify_spec (lint_spec) -> publish_spec_pr`:

1. **`enqueueSpecAuthoringRun` omits `agentOverride` and live `issueSnapshot`**: It does not forward `DEFAULT_AGENT_BACKEND` / `DEFAULT_AGENT_MODEL` into `orchestrator.createRun(...)`, nor does `/api/v1/projects/:id/issue-intakes/:issueNumber/author-spec` support opt-in `enqueueSpecAuthoring: true` or live snapshot capture (`adapter.readIssue` + `adapter.listIssueComments` + `buildIssueSnapshot`).
2. **`/api/v1/worker/claim` omits `spec_authoring` context**: Worker's `resolveIssueSnapshot(claimed)` and `resolveUpstreamInvestigateOutput(claimed)` expect `claimed.issueSnapshot`, `claimed.triageReport`, and `claimed.upstreamOutputs.investigate`, plus `existingChangeKeys` on `lint_spec` tasks. Currently `/api/v1/worker/claim` does not attach these fields from `issue_intakes` and `artifacts_evidence`.
3. **Control Plane `system` nodes (`post_triage` & `publish_spec_pr`) are never executed automatically**: Because workers obey the Zero-Secret Sandbox Invariant and never claim `kind === 'system'` tasks, `post_triage` and `publish_spec_pr` remain `ready` indefinitely after `investigate` and `verify_spec` succeed unless Control Plane claims and executes them via `orchestrator.claimSpecificSystemTask(...)` + `orchestrator.completeTask(...)`.
4. **`TrustedEvidenceAndPublisher.publishIdempotently` does not pass `draft?: boolean`**: Draft Spec PRs must be opened as draft reviews (`draft: true`) via `adapter.upsertReview({ ..., draft: input.draft })`.

## What Changes

1. **Draft PR support in `apps/control-plane/src/publisher-service.ts`**:
   - Add optional `draft?: boolean` to `TrustedEvidenceAndPublisher.publishIdempotently(input)` and forward `draft: input.draft` to `input.adapter.upsertReview(...)`.
   - Preserve all existing fail-closed checks (`verifyReleaseEligibility`, candidate ref drift check, post-upsert `review.headSha === input.expectedHeadSha` check, attestation signature check).
2. **`spec_authoring` enqueue & snapshot enrichment in `apps/control-plane/src/app.ts`**:
   - In `enqueueSpecAuthoringRun(...)`, forward `agentOverride` resolved from `process.env.DEFAULT_AGENT_BACKEND` and `process.env.DEFAULT_AGENT_MODEL` (matching the existing `POST /api/v1/runs` behavior).
   - Add helper `ensureIssueIntakeSnapshot(...)`: if `intake.metadata.issueSnapshot` is missing and `intake.sourceKind === 'forge_issue'`, attempt to read the live issue + comments via `adapter.readIssue` / `adapter.listIssueComments`, build a sanitized snapshot using `buildIssueSnapshot(...)` from `@aidevos-open/issue-intake`, and persist it under `intake.metadata.issueSnapshot` (falling back gracefully to a minimal sanitized snapshot `{ issueNumber, title, issueUrl, body: '', labels: [], comments: [] }` if the adapter does not implement `readIssue` or the call fails).
   - Extend `POST /api/v1/projects/:id/issue-intakes/:issueNumber/author-spec` to accept optional `enqueueSpecAuthoring?: boolean` and `baseSha?: string` (preserving 100% backward compatibility when `enqueueSpecAuthoring` is omitted/false). When `enqueueSpecAuthoring === true`, capture/ensure the issue snapshot, resolve `baseSha` via `resolveIssueBaseSha(project, body.baseSha)`, call `enqueueSpecAuthoringRun(...)`, and return `{ intake, specAuthoringRun }`.
3. **`/api/v1/worker/claim` context enrichment in `apps/control-plane/src/app.ts`**:
   - When `claimed.run.runKind === 'spec_authoring'` and `claimed.run.issueIntakeId` is set:
     - Load `intake = await issueIntakeRepository.getIntake(claimed.run.orgId, claimed.run.issueIntakeId)`.
     - Resolve `issueSnapshot` from `intake.metadata.issueSnapshot` (or minimal sanitized fallback from `intake.issueNumber`, `intake.title`, `intake.issueUrl`, `intake.profile`).
     - Resolve `triageReport` from current-generation `artifacts_evidence` (`slot === 'review-investigate'`, `payload.triageReport`) or `intake.metadata.triageReport`.
     - Load existing project spec change keys (`(await specStore.listSpecs(claimed.run.orgId, claimed.run.projectId)).map(s => s.changeKey)`) excluding `claimed.run.specChangeKey` and attach `existingChangeKeys` onto `claimed.task.input` when `claimed.task.input.role === 'lint_spec'` and `existingChangeKeys` is not already set.
     - Include `issueSnapshot`, `triageReport`, and `upstreamOutputs: triageReport ? { investigate: triageReport } : undefined` on the returned `claimed` payload.
4. **Control Plane automatic `system` task execution (`post_triage` & `publish_spec_pr`) in `apps/control-plane/src/app.ts`** (with clean helper module `apps/control-plane/src/spec-authoring-lifecycle.ts` so `app.ts` stays modular):
   - After `orchestrator.completeTask(body)` succeeds in `POST /api/v1/worker/complete`, when `detail?.run.runKind === 'spec_authoring'` and `body.status === 'succeeded'`:
     - **Case A — Ready `post_triage` system task (`task.kind === 'system' && task.nodeKey === 'post_triage' && task.state === 'ready'`)**:
       - Claim it atomically via `orchestrator.claimSpecificSystemTask({ orgId, runId, taskId, workerId: 'control-plane-system', leaseSeconds: 60 })`.
       - Extract `triageReport` from `body.output?.triageReport` or `artifacts_evidence` (`review-investigate`).
       - Render the Triage Card via `renderTriageCard(triageReport)` and marker via `triageMarkerKey(intake.issueNumber)` from `@aidevos-open/issue-intake`.
       - If `intake.sourceKind === 'forge_issue'` and `adapter.upsertIssueComment` exists, post/update the comment idempotently and record `triageCommentId`.
       - Persist `triageCommentId` and `metadata.triageReport` via `issueIntakeRepository.updateTriageState(...)` and append audit event `issue_triage_card_posted`.
       - Check `shouldHardStopBeforeAuthoring(triageReport)`:
         - If hard-stop applies (`classification` is `question`/`duplicate` or `confidence !== 'HIGH'`): transition `issue_intakes.phase` → `'awaiting_clarification'` (when current phase allows it), complete `post_triage` as `failed` (`failureCode: 'triage_hard_stop_clarification_required'`), append audit event `issue_triage_hard_stopped`, and do **not** unlock `author_spec`.
         - Else if `intake.phase === 'spec_authoring'`: complete `post_triage` as `succeeded`, unlocking `author_spec` (`state = 'ready'`).
         - Else (`intake.phase === 'triage_queued'`): transition `issue_intakes.phase` → `'triage_posted'` and leave `post_triage` completed/paused without starting `author_spec` (complete as `failed` with `failureCode: 'awaiting_author_spec_authorization'` or leave cleanly paused so `author_spec` never runs before maintainer authorization). Let's transition `intake.phase` → `'triage_posted'` and complete `post_triage` as `failed` with `failureCode: 'awaiting_author_spec_authorization'` (non-retriable `policy_denied` class — wait: make sure `classifyFailureCode` treats it as terminal or `post_triage` has no `failure_loop` edge, which it does NOT, so completing `post_triage` as failed immediately stops the run cleanly with 0 rework loops and 0 Spec PRs!).
     - **Case B — Ready `publish_spec_pr` system task (`task.kind === 'system' && task.nodeKey === 'publish_spec_pr' && task.state === 'ready'`)**:
       - Claim it atomically via `orchestrator.claimSpecificSystemTask(...)`.
       - Fail-closed gate checks: verify `detail.run.headSha`, `detail.run.diffSha`, candidate bundle evidence (`kind === 'candidate'`, matching `headSha` & `diffSha`), and `verify_spec` evidence (`kind === 'verification'`, `slot === 'verify-verify_spec'`, `exitCode === 0`, matching `headSha` & `diffSha`). If any check fails, complete `publish_spec_pr` as `failed` (`failureCode: 'spec_pr_publish_precondition_failed'`) and abort.
       - Sign attestation via `publisher.signAndStoreAttestation(...)` with `specChangeKey: intake.reservedChangeKey`, `approvalEvidenceIds: []`, and `gateReports` from `verify_spec`.
       - Call `publisher.publishIdempotently(...)` with `draft: true`, `requireHumanApproval: false`, `title: \`spec(${intake.reservedChangeKey}): ${intake.title}\``, `specChangeKey: intake.reservedChangeKey`, `sourceSha: detail.run.baseSha`, `sourceRef: \`refs/heads/aidevos/spec/${intake.reservedChangeKey}/g${detail.run.generation}\``.
       - Transition `issue_intakes.phase` → `'spec_pr_open'` (from `'spec_authoring'`) and persist `authoringReviewId: pullRequest.externalId`, `authoringHeadSha: detail.run.headSha`, `specPrUrl: pullRequest.url`, and `specPr: { reviewId: pullRequest.externalId, externalId: pullRequest.externalId, url: pullRequest.url, headSha: detail.run.headSha, generation: detail.run.generation }` in `issue_intakes.metadata`.
       - Best-effort update the Forge issue Triage Card comment (if `adapter.upsertIssueComment` exists and `triageReport` is available) appending the Draft Spec PR link.
       - Complete `publish_spec_pr` as `succeeded` (which transitions `runs.state` → `'published'`) and append audit event `spec_pr_published`.
5. **Comprehensive Fastify integration tests (`apps/control-plane/src/spec-authoring-lifecycle.test.ts`)**:
   - Test full `author-spec` (`enqueueSpecAuthoring: true`) → claim `investigate` (verifying `issueSnapshot` attached) → complete `investigate` (`HIGH` confidence) → automatic `post_triage` posts idempotent Triage Card comment via mock `GitForgeAdapter.upsertIssueComment` & unlocks `author_spec` → claim `author_spec` (verifying `triageReport` + `upstreamOutputs.investigate` attached) → complete `author_spec` → claim `verify_spec` (`lint_spec`, verifying `existingChangeKeys` attached) → complete `verify_spec` (`exitCode: 0`) → automatic `publish_spec_pr` signs attestation, pushes & opens Draft PR (`draft: true`), updates `issue_intakes` to `spec_pr_open` with `authoringReviewId` & `authoringHeadSha`, and marks run `published`.
   - Test hard-stop triage (`confidence: 'LOW'` or `classification: 'question'`): `post_triage` posts hard-stop Triage Card, transitions intake to `awaiting_clarification`, and blocks `author_spec` from ever becoming `ready`.
   - Test triage-only (`POST /triage` with `enqueueSpecAuthoring: true`, phase `triage_queued`): `post_triage` posts Triage Card, transitions intake to `triage_posted`, and does **not** unlock `author_spec`.
   - Test fail-closed `publish_spec_pr`: missing `verify-verify_spec` evidence or mismatched `headSha`/`diffSha` aborts publish with 0 calls to `adapter.upsertReview`.

## Acceptance Criteria

1. `TrustedEvidenceAndPublisher.publishIdempotently` accepts optional `draft?: boolean` and passes `draft: input.draft` through to `adapter.upsertReview`, while keeping fail-closed SHA, diff, and attestation signature checks unchanged.
2. `POST /api/v1/projects/:id/issue-intakes/:issueNumber/author-spec` preserves existing behavior when `enqueueSpecAuthoring` is omitted/false, and when `enqueueSpecAuthoring: true` ensures a sanitized `issueSnapshot`, resolves `baseSha`, and enqueues a `spec_authoring` run with `DEFAULT_AGENT_BACKEND`/`DEFAULT_AGENT_MODEL` overrides.
3. `POST /api/v1/worker/claim` enriches `spec_authoring` tasks with `issueSnapshot`, `triageReport`, `upstreamOutputs: { investigate }`, and `existingChangeKeys` (for `lint_spec`).
4. Completing `investigate` on a `spec_authoring` run automatically executes `post_triage` via `claimSpecificSystemTask`: renders and upserts the idempotent Triage Card on Forge issues, transitions to `awaiting_clarification` on hard-stop (`confidence !== 'HIGH'` or `question`/`duplicate`) without unlocking `author_spec`, transitions to `triage_posted` on triage-only (`phase === 'triage_queued'`) without unlocking `author_spec`, and unlocks `author_spec` when authorized (`phase === 'spec_authoring'` and high-confidence).
5. Completing `verify_spec` (`exitCode === 0`) automatically executes `publish_spec_pr` via `claimSpecificSystemTask`, fails closed on missing/mismatched verification evidence, signs attestation, opens a Draft Spec PR (`draft: true`), updates `issue_intakes` to `spec_pr_open` with `authoringReviewId` and `authoringHeadSha`, and transitions the run to `published`.
6. `pnpm build`, `pnpm typecheck`, `pnpm --filter @aidevos-open/control-plane test`, and `pnpm test` all pass cleanly.

## Target Paths

- `apps/control-plane/src/publisher-service.ts`
- `apps/control-plane/src/spec-authoring-lifecycle.ts`
- `apps/control-plane/src/app.ts`
- `apps/control-plane/src/spec-authoring-lifecycle.test.ts`

## Verification Commands

- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/control-plane test`
- `pnpm test`
