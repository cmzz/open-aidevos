# Proposal: Fail-Closed Exact-SHA Evidence Chain, Persistent ObjectStore, and Idempotent Forge Reconciler

## Why
Currently `pushCandidateBundleExact` silently returns on non-`file://` URIs, `GiteaForgeAdapter.upsertReview` is non-idempotent and hardcodes `127.0.0.1:3000`, `TrustedEvidenceAndPublisher` keeps evidence/PRs in memory with `memory://` URIs, attestation binds verification reports only by `taskId` with placeholder digests, and consuming human approval before remote write leaves publish failures unrecoverable.

## What Changes
- Enforce strict `(org_id, run_id, generation, head_sha, diff_sha)` matching across candidate, verification reports, human approval, and attestation; populate real `templateDigest`, `policyDigest`, and `toolchainDigest`.
- Replace `memory://` URIs with a pluggable `ObjectStore` adapter supporting shared filesystem volumes (Compose/dev) and S3/MinIO (enterprise).
- Make `pushCandidateBundleExact` fail-closed on unsupported/missing URIs and reject unexpected remote candidate ref drift; make `GiteaForgeAdapter.upsertReview` idempotent and parse real instance host from webhook repository URL; refuse synthesizing `headSha` when remote Forge response omits it.
- Persist `pull_requests` (`intent -> reconciling -> open`) in PostgreSQL and drive remote publication via an exclusive publish lease so crashes or network timeouts after push/PR creation reconcile cleanly to strictly 1 active PR/MR.

## Blueprint & Benchmark Heritage
- Hardens `004-sha-bound-attestation-and-multi-forge-publish` to meet `AGENTS.md` Guardrail #2 (Fail-Closed Verification).

## Explicit Non-Goals
- No external KMS/HSM signer yet (scheduled for `017`).
- No Merge Queue/Train automation yet (scheduled for `015`).

## Target Paths
- `packages/evidence/src/`
- `packages/forge/src/`
- `apps/control-plane/src/publisher-service.ts`
- `apps/control-plane/src/app.ts`

## Acceptance Criteria
- Tampered diff, stale approval, missing `expectedDiffSha`, or mismatched verifier SHA produces 0 Forge Checks.
- Non-`file://` or missing candidate bundle URI throws fail-closed instead of silently succeeding.
- Simulated disconnect after push or after PR creation reconciles to strictly 1 active PR/MR on retry or restart.

## Verification Commands
- `pnpm typecheck`
- `pnpm test`
- `pnpm build`
