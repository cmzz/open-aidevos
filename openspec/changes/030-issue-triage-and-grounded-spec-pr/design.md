# Design: Maintainer-Triggered Issue Triage, Grounded Draft OpenSpec PR & Dual-Path Handoff

## 1. Domain Package Architecture (`packages/issue-intake`)
- Export clean, pure domain services with zero direct Forge HTTP calls (all Forge I/O passes through `GitForgeAdapter`):
  - `admission.ts`: Evaluates webhook events against explicit trigger rules (`aidevos/triage`, `aidevos/spec`, `/aidevos triage`, `/aidevos spec`, `aidevos/auto-impl`), calls `adapter.readActorAccess()`, rejects bots/apps/non-write users fail-closed, and prevents duplicate active `spec_authoring` runs.
  - `snapshot.ts`: Fetches bounded issue body + recent comments (caps: 30 comments, 64 KiB total), strips/escapes hidden HTML comment payloads (`<!-- ... -->`) while flagging their presence, redacts secret patterns, and produces a content-addressed `IssueSnapshot` (`snapshotSha`) mounted strictly as untrusted data at `/workspace-input/issue-snapshot.json`.
  - `triage-card.ts`: Renders a concise single-card Markdown summary anchored with `<!-- aidevos:marker:triage-issue-<N> -->` (Classification, Grounded Citations `file:line`, Confidence, Clarifying Questions <= 3, Next Action instructions).
  - `profile.ts`: Selects `'bugfix'` vs `'feature'` OpenSpec profile from labels/classification and builds the prompt mission brief for `investigate` and `author_spec` roles.

## 2. Six Deterministic Anti-Slop Gates (`packages/openspec/src/spec-slop-guard.ts`)
Executed inside the worker verifier (`role: 'lint_spec'`, `network: 'none'`, `skipHydrate: true`) after `evaluateDiffPolicy`:
1. **Spec-Only Diff & File Mode Guard**: `git diff --raw -z` confirms every modified path matches `openspec/changes/<reserved_change_key>/{.openspec.yaml,proposal.md,design.md,tasks.md,specs/*/spec.md}` with mode `100644` (zero symlinks, gitlinks, executables, or code edits).
2. **Citation & Path Grounding**: Every declared `targetPath` (unless explicitly tagged `(new)` under an existing parent directory) and every `file:line` citation in `proposal.md` / `design.md` resolves cleanly in `baseSha`.
3. **Anti-Parrot Check**: Token 4-gram Jaccard/overlap similarity between `proposal.md` and raw untrusted issue body `< 0.70`; requires a non-empty `## Root Cause` (for `bugfix`) or `## Architecture Impact` (for `feature`) section.
4. **Testable Criteria Check**: `scanOpenSpecChangesFromDir` + `lintOpenSpec` returns `ready: true`, with at least one concrete H3 `### Scenario:` containing `- WHEN` and `- THEN` and rejecting tautological phrases (`resolve issue #`, `fix the bug`).
5. **Blast-Radius & Dedup Guard**: Enforces `targetPaths.length <= 15`, max unrelated top-level directory cap, and confirms `reserved_change_key` does not collide with another active change.
6. **Invariant & Command Allowlist Guard**: Rejects forbidden commercialization/secret terms (`stripe`, `docker.sock`, `DATABASE_URL` in sandbox) and validates every `verificationCommand` against the project's trusted command allowlist.

## 3. Control Plane `system` Action Runner & Dual-Path Merge Handoff
- Add a lightweight Control Plane loop (or task-completion hook) that executes ready `system` tasks (`post_issue_comment` and `publish_spec_pr`) using the trusted `GitForgeAdapter` and `TrustedEvidenceAndPublisher` — keeping raw Forge credentials completely outside worker sandboxes.
- `publish_spec_pr` builds a signed attestation over `(orgId, runId, generation, headSha, diffSha)`, pushes `refs/heads/ai-delivery/<org>/<run>/g<gen>`, and opens a **Draft PR** (`draft: true`, `title: docs(openspec): <title> (#<N>)`).
- On `review_merged` matching a `spec_authoring` PR `(org_id, project_id, external_id)`:
  1. Verify via `adapter.readReview()` that the PR merged into `project.defaultBranch` at landing commit `M`.
  2. Invoke `SpecSyncService.syncProjectSpecs({ orgId, projectId, sourceShaOverride: M })` and attach `(issue_intake_id, authoring_run_id, authoring_generation)` lineage to the newly frozen `specs` row.
  3. Update `issue_intakes.phase = 'spec_merged'` and update the Triage Card linking the frozen Spec in Fleet Console.
  4. If `intake.autoImplRequested === true` (set by maintainer-applied `aidevos/auto-impl` label on the Issue or Spec PR), idempotently enqueue a downstream `implementation` run with `request_key = impl:finalization:<intakeId>:<M>` and update `phase = 'impl_dispatched'`.
