# Delivery Engine Baseline Specification

## Purpose
Define the foundational, non-negotiable invariants of `aidevos-open` as an open-source enterprise internal AI-Native R&D delivery platform.

## Requirements

### Requirement: Repo-Native OpenSpec Truth
OpenSpec change artifacts SHALL reside inside the source Git repository under `openspec/changes/<change-id>/` and SHALL be discovered and frozen by exact `source_sha`.

#### Scenario: Discovering a spec committed to a source repository
- **WHEN** an engineer commits a valid OpenSpec directory under `openspec/changes/<change-id>/` in a registered GitHub, GHE, GitLab, or Gitea repository
- **THEN** `aidevos-open` discovers the change at its exact `source_sha`, runs pre-flight linting and sizing checks, and exposes it for batch dispatch without requiring manual file upload.

### Requirement: Zero-Secret Two-Phase Isolation
Task sandboxes SHALL execute in two isolated phases (`hydrate` and `start`) and SHALL NEVER receive PostgreSQL credentials, Docker socket mounts, attestation signing keys, or raw Git write tokens.

#### Scenario: Offline deterministic verification
- **WHEN** the independent verifier executes deterministic script gates against a candidate bundle
- **THEN** the container runs as non-root `10001:10001` with `CapDrop: ALL`, `no-new-privileges`, and `network=none`, and any non-zero exit code fails the gate closed.

### Requirement: Exact-SHA Immutable Publication
Pull Requests and Merge Requests SHALL only be published when signed attestation, verification reports, and required human approvals bind to the exact same `(org_id, run_id, generation, head_sha, diff_sha)`.

#### Scenario: Rejecting stale or tampered candidates
- **WHEN** a candidate bundle is mutated, an approval belongs to an earlier `generation`, or the remote Forge head drifts from `expectedHeadSha`
- **THEN** publication is aborted fail-closed and zero PRs/MRs are created or updated.
