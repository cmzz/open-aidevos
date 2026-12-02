# Proposal: Worker Incremental Rework from Previous Generation Candidate Bundle

## Why
During real multi-package self-bootstrapping (`g1 -> g2` failure loops), when `g1` produces a nearly complete candidate commit that fails verification on a single import or test assertion, `g2` currently starts from a clean `baseSha` checkout and discards all of `g1`'s work. Re-implementing an entire multi-package spec from scratch wastes tokens and risks hitting the 900s sandbox timeout on `g2`.

## What Changes
- Add a clean helper in `apps/worker/src/index.ts` (`restorePreviousGenerationCandidate`) invoked during `implement` when `run.generation > 1` and `claimed.previousFailureFeedback` is non-empty:
  - Locate the latest bundle matching `${run.id}-g${run.generation - 1}-e*.bundle` under `path.join(config.objectStoreRoot, 'bundles')` (selecting the highest numeric `leaseEpoch`).
  - Verify via `git fetch <bundlePath> HEAD` and `git merge-base --is-ancestor <run.baseSha> FETCH_HEAD` that the previous candidate shares the same `run.baseSha` (safely skipping restore if the run was rebased onto a newer `baseSha`).
  - Restore the previous candidate's working tree changes onto `workdir` while keeping `HEAD` detached at `run.baseSha` (e.g., applying the diff or resetting soft back to `run.baseSha` after checkout), so `git status` / `git diff` shows the exact `g(n-1)` changes ready for surgical repair and the final `g(n)` commit remains a single clean commit on `run.baseSha`.
- Extend `buildAgentMissionPrompt` in `apps/worker/src/index.ts` with an optional `reworkBaseRestored?: boolean` flag: when `true`, instruct the agent that its previous generation's edits are already restored in the workspace and it should inspect `git status` / `git diff` and apply only the minimal fix needed to pass verification.
- Add unit tests in `apps/worker/src/index.test.ts` covering both same-base incremental restoration (`g1 -> g2`) and rebased `baseSha` safe skip.

## Explicit Non-Goals
- Does NOT weaken fail-closed `head_sha` / `diff_sha` / `generation` attestation or lease fencing.
- Does NOT modify `packages/contracts`, `packages/db`, or `apps/control-plane`.

## Target Paths
- `apps/worker/src/index.ts`
- `apps/worker/src/index.test.ts`

## Acceptance Criteria
- When `g2` runs after `g1` with `previousFailureFeedback` and the same `baseSha`, `g1`'s committed changes are pre-restored in `workdir` while `HEAD` remains at `run.baseSha`, and `missionPrompt` clearly states that previous generation changes are restored for incremental repair.
- When `baseSha` has advanced (rebase where `baseSha` is not an ancestor of `g1` `FETCH_HEAD`) or no prior bundle exists, restoration is skipped cleanly without throwing.
- Unit tests in `apps/worker/src/index.test.ts` verify both paths, and `pnpm build`, `pnpm typecheck`, and `pnpm test` pass.

## Verification Commands
- `pnpm build`
- `pnpm typecheck`
- `pnpm test`
