# Proposal: Live 4-Screen Fleet Console Wiring and 10-Minute `docker compose up` E2E Loop

## Why
For enterprise teams and open-source adopters to trust and adopt `aidevos-open`, the 4-screen Fleet Console must operate against live Control Plane data (starting from repo-synced OpenSpecs) and `docker compose up` must deliver a real, repeatable, end-to-end verified Gitea PR in under 10 minutes with zero manual SQL or SSH.

## What Changes
- Connect all 4 screens in `apps/web` to live Control Plane REST endpoints:
  1. **Spec Intake**: live list of OpenSpecs synced from registered repos (`openspec/changes/*` @ `source_sha`), with 1-click "Sync from Repo" and Pre-Flight Linter details.
  2. **Batch Dispatch**: multi-select specs, real-time Blast-Radius Path Overlap warning, and SOP template selection to launch parallel runs.
  3. **Fleet Control Tower**: live polling/SSE Exception-First triage lanes (`AWAITING_REVIEW`, `VERIFY_FAILED`, `RUNNING`, `PUBLISHED`) with Retry and Abort actions.
  4. **PR Evidence Cockpit**: real colored unified diff hunks bound to `Verified Commit SHA`, offline verification command exit codes, attestation keyId badge, and 1-click `Approve & Publish PR/MR` / `Reject`.
- Complete `deploy/compose/bootstrap.mjs` so `docker compose up` automatically migrates PostgreSQL, initializes a real Gitea fixture repo containing `openspec/changes/first-change/`, registers the project, and seeds the 5 built-in workflow templates.
- Serve built `apps/web/dist` directly from `apps/control-plane` on `http://127.0.0.1:4100`.

## Blueprint & Benchmark Heritage
- Inherits the crisp 4-screen monochrome console and colored unified diff UX from `aidevos`.
- Absorbs **Codex Chief Architect's** 10-minute self-contained Gitea Compose loop and **Agent 5's** Exception-First Fleet UX.

## Explicit Non-Goals
- No drag-and-drop visual DAG canvas editor.
- No commercial analytics, billing, or marketing pages.

## Target Paths
- `apps/web/src/`
- `apps/control-plane/src/`
- `deploy/compose/`
- `docker-compose.yml`
