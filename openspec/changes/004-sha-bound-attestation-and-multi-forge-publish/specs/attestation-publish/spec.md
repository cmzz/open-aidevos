# SHA-Bound Attestation & Multi-Forge Publication Specification

## ADDED Requirements

### Requirement: Fail-Closed Release Gate
The publisher SHALL recompute `head_sha` and canonical `diff_sha` from the candidate bundle and verify all required gate reports, human approvals, and attestation signatures before touching any remote Forge.

#### Scenario: Blocking publication when approval is from a stale generation
- **WHEN** a run advances to `generation = 2` after rework and a publish is attempted using an approval recorded for `generation = 1`
- **THEN** `verifyReleaseEligibility` returns `generation_mismatch` and zero git push or Forge API calls are executed.

### Requirement: Idempotent PR/MR Publication Under Network Faults
Replaying publication after a network drop after push or after PR/MR creation SHALL reconcile to the single existing PR/MR rather than creating duplicates.

#### Scenario: Timeout after remote PR creation
- **WHEN** the Forge creates a PR/MR for `operation_key` but the HTTP response drops before `pull_requests` transitions to `open`
- **THEN** reconciliation finds the existing PR/MR matching `(source_ref, target_ref, head_sha)`, verifies no SHA drift, and transitions the single row to `open`.
