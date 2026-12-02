# Proposal: Interactive Spec Clarification, Cross-Model Adversarial Review, Superseding Revisions & Landing Proof

## Why
Single-shot triage and spec drafting (`030`) handles straightforward issues, but complex bugs and architectural features require iterative human-AI alignment:
1. Answering clarifying questions on the Issue thread without losing state or allowing unprivileged reporters to spam compute.
2. Catching subtle root-cause or architectural flaws before human maintainers spend time reviewing a Draft Spec PR via heterogeneous cross-model adversarial review (7th Anti-Slop gate) and optional offline bug reproduction probes (`role: 'repro'`).
3. Revising a Draft Spec PR after maintainer review comments (`g1 -> g2` superseding generation PRs) while preserving immutable candidate refs and exact-SHA attestation.
4. Cryptographically verifying the merge landing commit `M` (**Landing Proof**) before finalizing `specs` and optionally auto-dispatching `aidevos/auto-impl`, preventing squash/conflict-resolution tampering.

## What Changes
- **Maintainer-Gated Multi-Turn Clarification Loop**:
  - When an intake is in `awaiting_clarification`, external reporters may post answers on the Issue thread without triggering compute; when a verified maintainer comments `/aidevos clarify-ok` or `/aidevos spec`, Control Plane atomically decrements `issue_intakes.clarifications_left` (default cap `2`), snapshots the updated thread, and resumes investigation/authoring with zero held leases during human wait time.
- **Heterogeneous Cross-Model Adversarial Spec Review (7th Anti-Slop Gate)**:
  - Add a `spec_cross_review` (`role: 'cross_review'`, `readOnly: true`, `readOnlyWorkspace: true`, alternate CLI backend/model) node to `issue-triage-to-spec-bug.yaml` and `issue-triage-to-spec-feature.yaml`, with bounded `failure_loop` (`maxLoops: 1`) back to `author_spec` feeding structured critique.
- **Optional Ephemeral Bug Reproduction Probe (`role: 'repro'`)**:
  - Allow `bugfix` workflows to execute an optional `script` node (`role: 'repro'`, `network: 'none'`, `expectFailure: true`) against `baseSha` before authoring, capturing real failing test output as `artifacts_evidence(kind='log')` without requiring a candidate bundle.
- **Superseding Spec PR Revisions (`g1 -> g2`)**:
  - On maintainer `/aidevos revise` comment or `changes_requested` review on an active Draft Spec PR, lock the authoring run (`SELECT ... FOR UPDATE`), transition `issue_intakes.phase = 'superseding'`, decrement `rework_left` (`maxLoops <= 2`), close `g1` PR via `adapter.closeReview()` and mark `pull_requests(g1).state = 'stale'`, snapshot authorized review threads via `listReviewThreads()`, increment `generation = g + 1`, and publish a fresh attested Spec PR referencing `g1`'s review summary.
  - Fail closed on close/merge race (if `g1` merged while `superseding`, halt automatic handoff and require explicit operator reconciliation).
- **Cryptographic Landing Proof on Spec PR Merge**:
  - On `review_merged` for a `spec_authoring` PR, verify `capabilities.supportsProtectedLandingProof`, resolve landing commit `M` on `project.defaultBranch`, confirm the tree delta for `openspec/changes/<reserved_change_key>/**` matches the attested `B -> head_sha` change and `bundle_sha`, and in **one atomic Postgres transaction** mark PR `'merged'`, freeze `specs(source_sha = M)`, write the finalization `audit_events` record, and (if `auto_impl_requested`) enqueue the downstream `implementation` run.

## Blueprint & Benchmark Heritage
- Combines **AutoCodeRover** (reproduction-backed bug localization), **Factory.ai / Cross-Model Adversarial Hardening (`006`)**, and **Codex Strategic Audit** Landing Proof + generation supersession invariants.

## Explicit Non-Goals
- Does NOT implement in-place mutable Spec PR branch force-pushes (strictly superseding generation PRs in Phase 2).
- Does NOT implement unsolicited auto-triage on `issues.opened` or Jira/Linear connectors (delivered in `032`).

## Target Paths
- `packages/contracts/src/`
- `packages/forge/src/`
- `packages/issue-intake/src/`
- `packages/db/src/`
- `apps/control-plane/src/`
- `apps/worker/src/`
- `apps/web/src/`
- `templates/workflows/`

## Acceptance Criteria
- Maintainer confirming reporter clarification answers decrements `clarifications_left` and resumes authoring cleanly; unconfirmed external replies never schedule compute.
- `spec_cross_review` executes with an alternate read-only model on a `:ro` mount and routes blocking findings via bounded `failure_loop` back to `author_spec`.
- Optional `role: 'repro'` script runs offline against `baseSha`, records failing reproduction evidence as `kind='log'`, and does not break candidate-SHA verification gates.
- Maintainer `/aidevos revise` closes `g1` PR (`stale`), fences stale `g1` tasks, and publishes an attested `g2` Spec PR summarizing addressed review comments; close/merge races fail closed.
- Merge finalization verifies Landing Proof at commit `M` before freezing `specs` and (when `aidevos/auto-impl` is set) enqueuing the downstream `implementation` run in one atomic transaction; tampered squash merges fail closed.

## Verification Commands
- `pnpm build`
- `pnpm typecheck`
- `pnpm test`
