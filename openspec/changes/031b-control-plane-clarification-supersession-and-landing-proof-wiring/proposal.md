# Proposal: Control-Plane Clarification Loop, Superseding Spec PR & Cryptographic Landing Proof Wiring (Wave 8-2)

## Why
With `clarification.ts`, `supersession.ts`, and `landing-proof.ts` implemented and tested in `@aidevos-open/issue-intake` (`031a`), Control Plane needs to wire all three interactive refinement & security gates into webhook ingress and Spec PR merge finalization so multi-turn clarification, `g1 -> g2` Spec PR revisions, and tamper-proof Landing Proof enforcement operate live.

## What Changes
- **Maintainer-Gated Clarification Resume (`apps/control-plane/src/app.ts`)**:
  - When an `issue_comment_created` webhook arrives for an intake currently in `phase === 'awaiting_clarification'`, verify live actor access via `adapter.readActorAccess()` and evaluate `evaluateClarificationResume()`.
  - If denied (external unconfirmed reply or `clarificationsLeft === 0`), record a fail-closed `audit_events` entry and schedule zero runs.
  - If admitted (`/aidevos clarify-ok` or `/aidevos spec`), decrement `clarificationsLeft` in the intake store, transition phase to `'spec_authoring'`, and record audit telemetry.
- **Superseding Spec PR Revisions (`g1 -> g2`) (`apps/control-plane/src/app.ts`)**:
  - On `review_comment_created` (`/aidevos revise`) or `review_submitted` (`changes_requested`) targeting an intake in `phase === 'spec_pr_open'`, verify live maintainer access, run `evaluateRevisionRequest()` + `planSpecPrSupersession()`.
  - If `close_merge_race_detected` (PR already merged while superseding), fail closed, record audit event, and halt automatic handoff.
  - Otherwise transition intake phase to `'superseding'`, call `adapter.closeReview()` when available, mark the prior PR `'stale'`, persist updated `reworkLeft` / `nextGeneration` / review-thread feedback in intake metadata, and record audit trail.
- **Cryptographic Landing Proof on Spec PR Merge (`apps/control-plane/src/app.ts`)**:
  - In `review_merged` finalization for a `spec_authoring` intake, when landing proof payload/capabilities are evaluated (via `verifySpecLandingProof`), fail closed and refuse to transition `spec_merged` or enqueue `impl:finalization:...` whenever `supportsProtectedLandingProof` is false or `landingBundleSha` / file hashes mismatch the attested candidate (recording a `spec_landing_proof_failed` audit event).
- **Integration Tests (`apps/control-plane/src/issue-refinement.test.ts`)**:
  - Add Fastify `app.inject()` integration tests covering:
    1. Clarification resume: external reply denied (0 compute), maintainer `/aidevos clarify-ok` decrements `clarificationsLeft` and transitions to `spec_authoring`, exhausted `clarificationsLeft === 0` fails closed.
    2. Spec PR revision: maintainer `/aidevos revise` transitions `superseding`, closes `g1` PR, and records `nextGeneration`; close/merge race (`g1` already merged) fails closed cleanly.
    3. Landing Proof: valid proof finalizes `spec_merged` (and `impl_dispatched` when `autoImplRequested`); tampered squash merge bundle hash fails closed with zero downstream `implementation` runs enqueued.

## Target Paths
- `apps/control-plane/src/`

## Acceptance Criteria
- Control Plane enforces maintainer confirmation & turn caps on clarification resume, handles `g1 -> g2` Spec PR supersession with close/merge race protection, and rejects tampered Spec PR squash merges fail-closed via `verifySpecLandingProof`.
- All Control Plane builds, typechecks, and tests pass cleanly.

## Verification Commands
- `pnpm build`
- `pnpm --filter @aidevos-open/control-plane typecheck`
- `pnpm --filter @aidevos-open/control-plane test`
