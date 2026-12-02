# OpenSpec Change: 038b-wire-spec-authoring-lifecycle-into-cp

## Why

PR #35 (`038a-spec-authoring-lifecycle-engine`) added `draft?: boolean` to `TrustedEvidenceAndPublisher.publishIdempotently` and created the tested lifecycle engine in `apps/control-plane/src/spec-authoring-lifecycle.ts`. To enable real live end-to-end **Issue -> Investigate -> Triage Card -> Author Draft OpenSpec PR -> Offline Anti-Slop Lint -> Draft Spec PR** execution on Postgres 16 and local Gitea/GitHub/GitLab, we need two small steps:
1. Align the triage-only phase transition in `spec-authoring-lifecycle.ts` with Postgres 16's `0003_issue_intake.sql` `CHECK` constraint (use `'awaiting_clarification'` + `metadata.triageCardPosted = true` rather than a non-DB `'triage_posted'` phase string).
2. Wire `captureSanitizedIssueSnapshot`, `enrichSpecAuthoringClaimContext`, and `executeSpecAuthoringSystemTask` into the four corresponding call sites in `apps/control-plane/src/app.ts`, plus add a Fastify end-to-end wiring test.

## What Changes

1. **PG16 phase alignment in `apps/control-plane/src/spec-authoring-lifecycle.ts` (and `apps/control-plane/src/spec-authoring-lifecycle.test.ts`)**:
   - Use canonical `IssueIntakePhase` / `IssueIntakeRow` from `@aidevos-open/db` directly (removing the non-DB `'triage_posted'` string from `SpecAuthoringIssueIntakePhase` so `IssueIntakeRepository` matches with zero type mismatch and zero Postgres `CHECK` constraint failures).
   - In the triage-only branch (`intake.phase === 'triage_queued'`), persist `metadata: { ...intake.metadata, triageReport, triageCardPosted: true }` via `updateTriageState` and transition `phase` from `'triage_queued'` to `'awaiting_clarification'` (still completing `post_triage` as `failed` with `failureCode: 'awaiting_author_spec_authorization'` and returning `{ handled: true, action: 'triage_posted' }` so `author_spec` is never unlocked before authorization).
2. **Wire lifecycle engine into `apps/control-plane/src/app.ts`**:
   - **`enqueueSpecAuthoringRun`**: pass `agentOverride` resolved from `process.env.DEFAULT_AGENT_BACKEND` and `process.env.DEFAULT_AGENT_MODEL` into `orchestrator.createRun(...)` (matching `POST /api/v1/runs`).
   - **`POST /api/v1/projects/:id/issue-intakes/:issueNumber/triage` and `.../author-spec`**:
     - Extend `/author-spec` request body with optional `enqueueSpecAuthoring?: boolean` and `baseSha?: string` (keeping 100% backward compatibility when `enqueueSpecAuthoring` is omitted or false).
     - When `enqueueSpecAuthoring === true` (on `/triage` or `/author-spec`), call `captureSanitizedIssueSnapshot({ intake, project, adapter })` and persist `metadata.issueSnapshot` via `issueIntakeRepository.updateTriageState(...)` if not already set, then resolve `baseSha` via `resolveIssueBaseSha(project, body.baseSha)`, call `enqueueSpecAuthoringRun(...)`, and return `{ intake, specAuthoringRun }`.
   - **`POST /api/v1/worker/claim`**:
     - When `claimed.run.runKind === 'spec_authoring'` and `claimed.run.issueIntakeId` is present, load `intake = await issueIntakeRepository.getIntake(claimed.run.orgId, claimed.run.issueIntakeId)` and `existingChangeKeys = (await specStore.listSpecs(claimed.run.orgId, claimed.run.projectId)).map((s) => s.changeKey)`.
     - Call `enrichSpecAuthoringClaimContext({ claimed, intake, evidence, existingChangeKeys })`.
     - When `claimed.task.input.role === 'lint_spec'` and `claimed.task.input.existingChangeKeys` is not already set, attach `existingChangeKeys: enriched.existingChangeKeysForLint` onto the returned `task.input`.
     - Return `issueSnapshot`, `triageReport`, and `upstreamOutputs` on the `claimed` payload.
   - **`POST /api/v1/worker/complete`**:
     - After `orchestrator.completeTask(body)` succeeds and evidence is recorded, when `detail?.run.runKind === 'spec_authoring'` and `body.status === 'succeeded'`, fetch the refreshed run detail (`await orchestrator.getRun(body.orgId, body.runId)`) and project/adapter, and call `executeSpecAuthoringSystemTask({ orchestrator, publisher, issueIntakeRepository, adapter, project, detail: freshDetail, completedTaskOutput: body.output, appendAudit: (entry) => publisher.appendAudit(entry), emitOrgEvent })`.
     - Emit updated `run_updated` SSE event reflecting the post-system-task run state.
3. **End-to-end Fastify wiring test (`apps/control-plane/src/spec-authoring-wiring.test.ts`)**:
   - Build the Fastify app via `buildControlPlaneApp` with a mock `GitForgeAdapter` (`readIssue`, `listIssueComments`, `upsertIssueComment`, `grant`, `readRef`, `pushExact`, `upsertReview`, `writeCheck`), register a project, trigger `POST /api/v1/projects/:id/issue-intakes/77/author-spec` with `{ enqueueSpecAuthoring: true, baseSha }`, and drive the full worker `claim -> complete` loop across `investigate` -> automatic `post_triage` -> `author_spec` -> `verify_spec` -> automatic `publish_spec_pr`.
   - Assert: sanitized `issueSnapshot` delivered to `investigate`, idempotent Triage Card posted on Forge issue, `triageReport` + `upstreamOutputs.investigate` delivered to `author_spec`, `existingChangeKeys` delivered to `verify_spec`, Draft Spec PR opened (`draft: true`), `issue_intakes.phase === 'spec_pr_open'` with `authoringReviewId` & `authoringHeadSha`, and final `run.state === 'published'`.

## Acceptance Criteria

1. `SpecAuthoringIssueIntakePhase` uses only Postgres-valid `IssueIntakePhase` values from `0003_issue_intake.sql`, and triage-only `post_triage` transitions `triage_queued -> awaiting_clarification` with `metadata.triageCardPosted = true`.
2. `app.ts` wires `captureSanitizedIssueSnapshot`, `enqueueSpecAuthoringRun` (`agentOverride`), `enrichSpecAuthoringClaimContext` (`/api/v1/worker/claim`), and `executeSpecAuthoringSystemTask` (`/api/v1/worker/complete`) cleanly with zero regressions on existing routes/tests.
3. `apps/control-plane/src/spec-authoring-wiring.test.ts` proves the full Fastify HTTP `author-spec -> investigate -> post_triage -> author_spec -> verify_spec -> publish_spec_pr` lifecycle end-to-end.
4. `pnpm build`, `pnpm typecheck`, and `pnpm --filter @aidevos-open/control-plane test` pass cleanly.

## Target Paths

- `apps/control-plane/src/spec-authoring-lifecycle.ts`
- `apps/control-plane/src/spec-authoring-lifecycle.test.ts`
- `apps/control-plane/src/app.ts`
- `apps/control-plane/src/spec-authoring-wiring.test.ts`

## Verification Commands

- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/control-plane test`
