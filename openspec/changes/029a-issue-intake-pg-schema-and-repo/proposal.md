# Proposal: Issue Intake PostgreSQL 13th Table (`issue_intakes`) & RLS Repository (Wave 7B-1)

## Why
To support a clean upstream `Issue -> Investigation -> OpenSpec PR -> Spec Discovery -> Impl` lifecycle without polluting `specs` with synthetic pre-Git draft rows, `aidevos-open` needs a dedicated org-isolated `issue_intakes` table (`0003_issue_intake.sql`, 13th core table with `FORCE ROW LEVEL SECURITY`), typed `runs.run_kind` (`'implementation' | 'spec_authoring'`), full SQL lineage from `specs` back to `issue_intakes` and authoring `pull_requests`, and `PgIssueIntakeRepository`.

## What Changes
- **PostgreSQL Migration (`packages/db/migrations/0003_issue_intake.sql`)**:
  - Create table `issue_intakes`:
    - `PRIMARY KEY (org_id, id)`
    - `FOREIGN KEY (org_id, project_id) REFERENCES projects(org_id, id)`
    - `source_kind text NOT NULL CHECK (source_kind IN ('forge_issue', 'jira', 'linear'))`
    - `external_issue_id text NOT NULL`, `issue_number text NOT NULL`, `issue_url text`, `title text NOT NULL`
    - `reserved_change_key text NOT NULL`
    - `profile text NOT NULL DEFAULT 'bugfix' CHECK (profile IN ('bugfix', 'feature'))`
    - `phase text NOT NULL CHECK (phase IN ('triage_queued', 'investigating', 'awaiting_clarification', 'spec_authoring', 'spec_pr_open', 'superseding', 'spec_merged', 'impl_dispatched', 'closed'))`
    - `triage_comment_id text`, `latest_issue_snapshot_sha sha256_hex`, `clarifications_left smallint NOT NULL DEFAULT 2 CHECK (clarifications_left >= 0)`, `auto_impl_requested boolean NOT NULL DEFAULT false`, `metadata jsonb NOT NULL DEFAULT '{}'::jsonb`, `created_at timestamptz NOT NULL DEFAULT now()`, `updated_at timestamptz NOT NULL DEFAULT now()`
    - `UNIQUE (org_id, project_id, source_kind, external_issue_id)`
    - Partial unique index: `UNIQUE (org_id, project_id, reserved_change_key) WHERE phase <> 'closed'`
    - `ENABLE ROW LEVEL SECURITY`, `FORCE ROW LEVEL SECURITY`, and org isolation policy `org_isolation_issue_intakes`.
  - Extend `runs`:
    - `run_kind text NOT NULL DEFAULT 'implementation' CHECK (run_kind IN ('implementation', 'spec_authoring'))`
    - `issue_intake_id uuid` with FK `(org_id, issue_intake_id) REFERENCES issue_intakes(org_id, id)`
    - `ALTER TABLE runs ALTER COLUMN spec_id DROP NOT NULL`
    - `CHECK ((run_kind = 'implementation' AND spec_id IS NOT NULL) OR (run_kind = 'spec_authoring' AND spec_id IS NULL AND issue_intake_id IS NOT NULL))`
    - Partial unique index enforcing at most 1 active `spec_authoring` run per `(org_id, issue_intake_id)` where `state NOT IN ('published', 'failed', 'cancelled')`.
  - Extend `specs` lineage:
    - Add `UNIQUE (org_id, project_id, run_id, generation)` on `pull_requests` (supporting composite FK).
    - Add nullable `issue_intake_id uuid`, `authoring_run_id uuid`, `authoring_generation integer` to `specs` with all-or-none authoring check, composite FK to `pull_requests(org_id, project_id, run_id, generation)`, FK to `issue_intakes(org_id, id)`, and `CHECK (state <> 'frozen' OR source_sha IS NOT NULL)`.
- **Repository (`packages/db/src/issue-intake-repo.ts`, `packages/db/src/index.ts`)**:
  - Implement `PgIssueIntakeRepository` using `withOrgTransaction` with RLS-scoped `upsertIntake`, `getIntake`, `findByExternalIssue`, `listProjectIntakes`, `transitionPhase`, `updateTriageState`, and `reserveChangeKey`.
- **Schema Guard & Docs (`packages/db/src/schema.test.ts`, `packages/db/src/issue-intake-repo.test.ts`, `PROJECT.md`, `docs/architecture.md`)**:
  - Update `packages/db/src/schema.test.ts` to verify all 13 core tables (including `issue_intakes` + `FORCE ROW LEVEL SECURITY` + `0003_issue_intake.sql` constraints).
  - Add unit tests in `packages/db/src/issue-intake-repo.test.ts` covering idempotent upsert, phase transitions, and `reserved_change_key` conflict handling.
  - Update `PROJECT.md` and `docs/architecture.md` to document the 13-table schema (`issue_intakes` + `FORCE RLS`).

## Explicit Non-Goals
- Does NOT modify `packages/forge` or `packages/contracts` (delivered separately in Wave 7B-2 `029b`).

## Target Paths
- `packages/db/migrations/`
- `packages/db/src/`
- `PROJECT.md`
- `docs/architecture.md`

## Acceptance Criteria
- `0003_issue_intake.sql` defines `issue_intakes` with `FORCE ROW LEVEL SECURITY`, unique issue identity, active `reserved_change_key` partial index, `runs.run_kind` mutual-exclusion `CHECK`, and `specs` lineage FKs.
- `PgIssueIntakeRepository` is exported from `@aidevos-open/db` and passes unit tests.
- `packages/db/src/schema.test.ts`, `PROJECT.md`, and `docs/architecture.md` accurately reflect the 13-table schema.

## Verification Commands
- `pnpm --filter @aidevos-open/contracts build`
- `pnpm --filter @aidevos-open/db build`
- `pnpm --filter @aidevos-open/db typecheck`
- `pnpm --filter @aidevos-open/db test`
