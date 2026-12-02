# Proposal: Clarification Gate, Superseding Spec PR Planner & Cryptographic Landing Proof (Wave 8-1)

## Why
To support iterative human-AI alignment on complex bugs and features (`031`), `@aidevos-open/issue-intake` needs three pure, deterministic, fail-closed domain modules:
1. Maintainer-gated multi-turn clarification & revision command handling (`clarificationsLeft` cap enforcement, `/aidevos clarify-ok`, `/aidevos revise`).
2. `g1 -> g2` superseding Spec PR planning and close/merge race detection (`reworkLeft` cap `<= 2`, authorized review-thread snapshotting).
3. Cryptographic **Landing Proof** verification confirming that the merged tree at default-branch landing commit `M` under `openspec/changes/${reservedChangeKey}/**` matches the exact attested candidate `bundleSha` and file hashes before freezing `specs` or auto-dispatching `aidevos/auto-impl`.

## What Changes
- **`packages/issue-intake/src/clarification.ts`**:
  - Export `evaluateClarificationResume(input)` recognizing verified maintainer `/aidevos clarify-ok` or `/aidevos spec` comments while `phase === 'awaiting_clarification'`, decrementing `clarificationsLeft` by 1 when `> 0`, and failing closed (`reason: 'clarification_cap_exhausted'` or `'maintainer_confirmation_required'`) when `clarificationsLeft <= 0` or actor is not a verified human maintainer.
  - Export `evaluateRevisionRequest(input)` recognizing maintainer `/aidevos revise` or `changes_requested` review on an active Spec PR (`phase === 'spec_pr_open'`), enforcing `reworkLeft > 0` (`maxRework <= 2`).
- **`packages/issue-intake/src/supersession.ts`**:
  - Export `planSpecPrSupersession(input)` checking `currentReviewState` (failing closed with `reason: 'close_merge_race_detected'` if `g1` is already `'merged'` while `superseding`!), advancing `nextGeneration = generation + 1`, decrementing `reworkLeft`, and building a sanitized review-thread feedback summary from `ForgeReviewThread[]` (capped & secret-redacted via `snapshot.ts` conventions).
- **`packages/issue-intake/src/landing-proof.ts`**:
  - Export `verifySpecLandingProof(input)` verifying:
    - `capabilities.supportsProtectedLandingProof === true` (fail closed if `false`)
    - `targetRef === 'refs/heads/' + defaultBranch`
    - `landingFiles` under `openspec/changes/${reservedChangeKey}/**` match the attested `attestedFiles` exact path set and SHA-256 content hashes AND `landingBundleSha === attestedBundleSha` (rejecting tampered squash merges or extra/missing files with structured `violations`).
- **Exports & Tests (`packages/issue-intake/src/index.ts`, `packages/issue-intake/src/refinement.test.ts`)**:
  - Re-export `clarification.ts`, `supersession.ts`, and `landing-proof.ts` from `packages/issue-intake/src/index.ts`.
  - Add thorough Vitest unit tests covering clarification caps, non-maintainer denial, `g1 -> g2` supersession + close/merge race fail-closed, and Landing Proof pass vs tampered squash rejection.

## Target Paths
- `packages/issue-intake/src/clarification.ts`
- `packages/issue-intake/src/supersession.ts`
- `packages/issue-intake/src/landing-proof.ts`
- `packages/issue-intake/src/index.ts`
- `packages/issue-intake/src/refinement.test.ts`

## Acceptance Criteria
- All 3 domain modules (`clarification.ts`, `supersession.ts`, `landing-proof.ts`) are exported from `@aidevos-open/issue-intake` and pass comprehensive unit tests.
- Tampered squash merges, close/merge races, exhausted clarification turns, and unconfirmed external replies all fail closed cleanly.

## Verification Commands
- `pnpm build`
- `pnpm --filter @aidevos-open/issue-intake typecheck`
- `pnpm --filter @aidevos-open/issue-intake test`
