# Design: Interactive Spec Refinement, Cross-Model Review & Landing Proof

## 1. Clarification State Machine (Zero Held Worker Leases)
- When `investigate` emits confidence `< HIGH` with `clarifyingQuestions.length > 0`, Control Plane updates the Triage Card and transitions `issue_intakes.phase = 'awaiting_clarification'`, marking the triage run paused/completed so **zero worker leases are held** while waiting hours or days for humans.
- External comments on the issue are ignored by the scheduler until a verified maintainer invokes `/aidevos clarify-ok` or `/aidevos spec`, at which point Control Plane verifies `clarifications_left > 0`, snapshots the latest bounded thread, decrements `clarifications_left`, and schedules the next bounded authoring run/generation.

## 2. Superseding Spec PR Generation Protocol (`g1 -> g2`)
1. Verify actor write permission + active generation match (`event.reviewId === currentPr.externalId`).
2. Inside Postgres row lock (`SELECT ... FOR UPDATE` on authoring run + `issue_intake`): verify `rework_left > 0`, set `issue_intakes.phase = 'superseding'`, decrement `rework_left`.
3. Call `adapter.readReview()` + `adapter.closeReview(repo, pr.externalId, pr.headSha)`. If `readReview()` reports `state === 'merged'`, abort fail-closed and record an audit event requiring manual reconciliation.
4. Mark `pull_requests(g1).state = 'stale'`, snapshot authorized comments from `adapter.listReviewThreads()`, increment `runs.generation = g + 1`, reset `head_sha = NULL` and `diff_sha = NULL`, fence all prior-generation tasks, and schedule `author_spec -> verify_spec -> spec_cross_review -> publish_spec_pr` on `refs/heads/ai-delivery/<org>/<run>/g<g+1>`.

## 3. Cryptographic Landing Proof & Atomic Finalization
- On `review_merged` for a `spec_authoring` PR:
  1. Require `adapter.capabilities(repo).supportsProtectedLandingProof === true`; otherwise record manual-finalization-required audit event and fail closed for auto-impl.
  2. Call `adapter.readReview(repo, event.reviewId)` to obtain authoritative `mergeCommitSha` (`M`), `targetRef`, and `mergedSourceHeadSha`. Verify `targetRef === 'refs/heads/' + project.defaultBranch`.
  3. Fetch commit `M` into the bare mirror, scan `git archive M openspec/changes/<reserved_change_key>`, and verify that the resulting `bundleSha` and normalized subtree diff match the attested `g` Spec PR `bundleSha` / `diff_sha` (fail closed if a squash or conflict resolution altered the spec outside attested review).
  4. Execute a single tenant-RLS Postgres transaction: CAS `pull_requests.state = 'merged'` + `issue_intakes.phase = 'spec_merged'` + insert frozen `specs(source_sha = M, bundle_sha, issue_intake_id, authoring_run_id, authoring_generation)` + insert `audit_events(event_key = 'finalization:<orgId>:<runId>:g<gen>')` + optionally enqueue `implementation` run (`request_key = 'impl:finalization:<finalizationId>'`, `base_sha = M`) and set `phase = 'impl_dispatched'`.

## 4. Pre-Candidate `role: 'repro'` Verification Contract
- Allow `script` nodes with `role: 'repro'` and `expectFailure: true` to run in `--network=none` directly on `baseSha` without requiring `candidateBundleUri` or `run.headSha`.
- Record reproduction stdout/stderr and exit code into `artifacts_evidence(kind = 'log')` and `tasks.output`, and exclude `role: 'repro'` from post-candidate `exitCode === 0` release gates in `executePublicationForRun`.
