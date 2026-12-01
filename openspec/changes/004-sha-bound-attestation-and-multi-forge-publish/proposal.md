# Proposal: SHA-Bound Attestation, Human Approval Gate, and Multi-Forge Idempotent PR/MR Publisher

## Why
Verification is worthless unless the exact commit SHA verified offline is the exact commit SHA reviewed by a human and published to GitHub, GitHub Enterprise, GitLab, or Gitea — with zero duplicate PRs on network retries and zero token leakage in Git commands or logs.

## What Changes
- Wire `packages/evidence` canonical binary `diff_sha` calculation (fixed git options, `-c diff.external=` / `--no-textconv`) and `HmacKeyringAttestor` signing/verification directly into the trusted Control Plane publisher.
- Implement `POST /api/v1/runs/:id/approve` and `POST /api/v1/runs/:id/reject` recording immutable `approval` evidence bound strictly to `(generation, head_sha, diff_sha, actor_subject)` and writing to `audit_events`.
- Implement real Git bundle exact-ref push (`GIT_ASKPASS` `0o700` temp script, `http.followRedirects=false`, `core.hooksPath=/dev/null`, secret redaction) in `packages/forge` for **GitHub**, **GitHub Enterprise (GHE)**, **GitLab**, and **Gitea**.
- Implement the durable `pull_requests` reconciliation state machine (`intent -> reconciling -> open`) with exact-SHA Commit Status / Check Run writeback and structured Proof-of-Work PR/MR description (linking back to `openspec/changes/<change-id>/` at `source_sha`).

## Blueprint & Benchmark Heritage
- Inherits out-of-workspace HMAC attestation, `GIT_ASKPASS` zero-CLI-secret push, and exact-SHA read-back from `aidevos`, while unifying the previously split Hosted vs legacy verification paths and eliminating all soft-skip fallbacks.
- Absorbs **Ramp Inspect** human attribution & segregation of duties and **Codex Audit** `intent -> reconciling -> open` idempotent writeback.

## Explicit Non-Goals
- No auto-merge / Merge Train enqueueing yet (Wave 2 `008`).
- No KMS/HSM external signing backend yet (Wave 3 `009`).

## Target Paths
- `packages/evidence/src/`
- `packages/forge/src/`
- `apps/control-plane/src/`
