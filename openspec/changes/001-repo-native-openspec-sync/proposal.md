# Proposal: Repo-Native OpenSpec Discovery, Sync, and Freezing

## Why
OpenSpec artifacts (`openspec/changes/<change-id>/`) can only be authored accurately inside the source repository alongside the real codebase. Uploading detached spec files into an external web UI breaks version control, causes context drift, and creates friction for engineering teams.

## What Changes
- Implement repo-native OpenSpec scanning and parsing in `packages/openspec` that reads `openspec/changes/*` directly from a checked-out bare mirror or Git tree at an exact `source_sha` (skipping `openspec/changes/archive/`).
- Support optional in-repo workflow/policy declarations (`openspec/config.yaml` and `.aidevos/workflow.yaml`, inspired by OpenAI Symphony's in-repo `WORKFLOW.md`).
- Add Control Plane endpoints (`POST /api/v1/projects/:id/sync-specs`, `GET /api/v1/projects/:id/specs`, and webhook trigger handling for GitHub/GHE/GitLab/Gitea pushes) to discover, lint, size, and freeze specs into the `specs` table with immutable `bundle_sha` and `source_sha`.
- Keep all spec edits in Git: modifying a change in Git creates a new immutable `revision` rather than mutating a frozen spec in place.

## Blueprint & Benchmark Heritage
- Inherits `OpenSpec` directory conventions (`proposal.md`, `design.md`, `tasks.md`, `specs/*/spec.md`) from `aidevos`.
- Absorbs in-repo policy-as-code philosophy from **OpenAI Symphony (`WORKFLOW.md`)** and constitutional constraints from **GitHub Spec Kit**.

## Explicit Non-Goals
- No detached web-only file upload editor for creating canonical specs.
- No Jira/Linear Issue-to-OpenSpec draft PR compiler yet (scheduled for Wave 2 `006`).

## Target Paths
- `packages/openspec/src/`
- `packages/forge/src/`
- `apps/control-plane/src/`
