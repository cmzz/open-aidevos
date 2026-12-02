# Design: Issue Intake Schema & Multi-Forge Issue/Review Adapters

## 1. 13-Table PostgreSQL Schema (`0003_issue_intake.sql`)
- **`issue_intakes` table**:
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
  - `ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY` + `CREATE POLICY org_isolation_issue_intakes ON issue_intakes USING (org_id = current_setting('app.org_id', true)::uuid)`.
- **`runs` extension**:
  - `run_kind text NOT NULL DEFAULT 'implementation' CHECK (run_kind IN ('implementation', 'spec_authoring'))`
  - `issue_intake_id uuid` with FK `(org_id, issue_intake_id) REFERENCES issue_intakes(org_id, id)`
  - `ALTER TABLE runs ALTER COLUMN spec_id DROP NOT NULL`
  - `CHECK ((run_kind = 'implementation' AND spec_id IS NOT NULL) OR (run_kind = 'spec_authoring' AND spec_id IS NULL AND issue_intake_id IS NOT NULL))`
  - Partial unique index: `UNIQUE (org_id, issue_intake_id) WHERE run_kind = 'spec_authoring' AND state NOT IN ('published', 'failed', 'cancelled')`.
- **`specs` lineage extension**:
  - Add `UNIQUE (org_id, project_id, run_id, generation)` on `pull_requests` to support composite FK.
  - Add nullable `issue_intake_id uuid`, `authoring_run_id uuid`, `authoring_generation integer` to `specs` with all-or-none authoring check and composite FK to `pull_requests(org_id, project_id, run_id, generation)` and `issue_intakes(org_id, id)`.
  - Add `CHECK (state <> 'frozen' OR source_sha IS NOT NULL)`.

## 2. Multi-Forge Adapter Mapping (`packages/forge`)
- **Idempotent Triage Card (`upsertIssueComment`)**: Search existing comments for `<!-- aidevos:marker:<markerKey> -->`; if found, `PATCH`/`PUT` update that comment in place; otherwise `POST` a new comment containing the marker. Guarantees zero thread spam across retries.
- **Authoritative Actor Access (`readActorAccess`)**:
  - GitHub / GHE: `GET /repos/{owner}/{repo}/collaborators/{username}/permission` (or numeric ID lookup) -> normalize `admin | maintain | write | triage | read | none | unknown` + `actorType`. Never trust `[bot]` suffix as privileged.
  - GitLab: `GET /projects/{id}/members/all/{user_id}` -> normalize access level (`>= 30` Developer -> `'write'`, `>= 40` Maintainer -> `'maintain'`, `50` Owner -> `'admin'`).
  - Gitea: `GET /repos/{owner}/{repo}/collaborators/{username}/permission` -> normalize permission cleanly.
- **GitHub/GHE `issue_comment` Disambiguation**: Inspect `Boolean(payload.issue?.pull_request)` inside `GitHubForgeAdapter.verifyAndNormalizeWebhook` so PR comments emit `'review_comment_created'` and Issue comments emit `'issue_comment_created'`.
