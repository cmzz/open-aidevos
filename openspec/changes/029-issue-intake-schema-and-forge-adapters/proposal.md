# Proposal: Issue Intake Schema (`issue_intakes`) and Multi-Forge Issue/Review Adapters

## Why
To support a clean upstream `Issue -> Investigation -> OpenSpec PR -> Spec Discovery -> Impl` lifecycle without polluting `specs` with synthetic pre-Git draft rows, `aidevos-open` needs:
1. A dedicated, org-isolated `issue_intakes` PostgreSQL table (`0003_issue_intake.sql`, 13th core table with `FORCE ROW LEVEL SECURITY`) plus typed `runs.run_kind` (`'implementation' | 'spec_authoring'`) and full SQL lineage from `specs` back to `issue_intakes` and authoring `pull_requests`.
2. Forge-agnostic `GitForgeAdapter` Issue, Comment, Label, Actor Permission, and Review Thread capabilities implemented identically across **GitHub**, **GitHub Enterprise (GHE)**, **GitLab**, and **Gitea** inside `packages/forge`.

## What Changes
- **PostgreSQL Migration `0003_issue_intake.sql`**:
  - Create table `issue_intakes` (`FORCE ROW LEVEL SECURITY`, org-scoped RLS policy) with `UNIQUE (org_id, project_id, source_kind, external_issue_id)` (`source_kind IN ('forge_issue', 'jira', 'linear')`), `reserved_change_key` (unique while active), `profile` (`'bugfix' | 'feature'`), `phase`, `triage_comment_id`, `latest_issue_snapshot_sha`, `clarifications_left`, `auto_impl_requested`, and `metadata`.
  - Extend `runs` with `run_kind` (`'implementation' | 'spec_authoring'`), nullable `spec_id`, and `issue_intake_id` FK with strict `CHECK` constraints plus partial unique index enforcing at most 1 active `spec_authoring` run per `issue_intake_id`.
  - Extend `specs` with nullable `issue_intake_id`, `authoring_run_id`, and `authoring_generation` (composite FK to `pull_requests(org_id, project_id, run_id, generation)`), plus `CHECK (state <> 'frozen' OR source_sha IS NOT NULL)`.
  - Update `packages/db/src/schema.test.ts` and `PROJECT.md` / `docs/architecture.md` to honestly reflect the 13 core tables with strict org RLS.
- **`PgIssueIntakeRepository` (`packages/db/src/issue-intake-repo.ts`)**:
  - Implement RLS-scoped CRUD, idempotent `upsertIntake`, atomic phase transitions, `reserved_change_key` reservation, and lineage queries.
- **Multi-Forge `GitForgeAdapter` Extensions (`packages/contracts` + `packages/forge`)**:
  - Expand `ForgeCapabilities` with `supportsIssueAuthorAssociation`, `supportsHeadBoundReviewApproval`, and `supportsProtectedLandingProof`.
  - Add normalized methods to `GitForgeAdapter` and all 4 adapters (`GitHub`, `GHE`, `GitLab`, `Gitea`): `readIssue`, `listIssueComments`, `readActorAccess`, `upsertIssueComment` (idempotent HTML marker update), `setLabels`, `readReview`, `listReviewThreads`, `closeReview`, and `markReviewReady`.
  - Upgrade `ForgeEvent` to carry typed `actor` (`human | app | bot | unknown`), `payloadSha`, and issue/comment/review event variants (`issue_opened`, `issue_labeled`, `issue_comment_created`, `review_submitted`, `review_comment_created`).

## Blueprint & Benchmark Heritage
- Preserves `AGENTS.md` Rule #4 (Forge-Agnostic Core) and absorbs **Linear AIG** / **GitHub Copilot Coding Agent** live actor permission verification (never trusting `[bot]` suffixes or stale association hints).

## Explicit Non-Goals
- Does NOT implement the `packages/issue-intake` orchestration logic, worker `investigate`/`verify_spec` tasks, or Fleet Console UI yet (delivered in `030`).
- Does NOT touch immutable guard files (`WORKFLOW.md`, `AGENTS.md`, `.github/workflows/**`).

## Target Paths
- `packages/contracts/src/`
- `packages/db/migrations/`
- `packages/db/src/`
- `packages/forge/src/`
- `PROJECT.md`
- `docs/architecture.md`

## Acceptance Criteria
- `0003_issue_intake.sql` applies cleanly on PostgreSQL 16 after `0001` and `0002`, enforces `FORCE ROW LEVEL SECURITY` on `issue_intakes`, prevents duplicate `(org_id, project_id, source_kind, external_issue_id)`, and enforces mutual-exclusion `CHECK` between `implementation` and `spec_authoring` runs.
- `PgIssueIntakeRepository` passes unit/contract tests for idempotent intake upsert, phase transitions, and `reserved_change_key` conflict rejection.
- All 4 Forge adapters (`GitHub`, `GHE`, `GitLab`, `Gitea`) implement and pass contract tests for `readIssue`, `listIssueComments`, `readActorAccess`, `upsertIssueComment`, `setLabels`, `readReview`, `listReviewThreads`, `closeReview`, `markReviewReady`, and normalized issue/comment/review webhook events.
- `PROJECT.md`, `docs/architecture.md`, and `packages/db/src/schema.test.ts` consistently document and verify the 13-table schema.

## Verification Commands
- `pnpm build`
- `pnpm typecheck`
- `pnpm test`
