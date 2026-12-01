# Fleet Console & 10-Minute Compose E2E Specification

## ADDED Requirements

### Requirement: Live Repo-Synced Console Operations
The 4-screen Fleet Console SHALL discover OpenSpecs from registered Git repositories, warn on batch path overlaps before dispatch, triage exceptions in the Fleet Tower, and require explicit SHA-bound approval in the PR Evidence Cockpit.

#### Scenario: End-to-end 10-minute Compose happy path
- **WHEN** a developer runs `docker compose up -d` and opens `http://127.0.0.1:4100`
- **THEN** `first-change` synced from the local Gitea repo is visible in Spec Intake, dispatches cleanly through isolated execution and `--network=none` verification, renders real unified diff hunks bound to `head_sha`, and publishes a real Gitea PR whose remote head equals `head_sha` upon approval.
