-- Issue intake schema for the upstream Issue -> OpenSpec -> implementation lifecycle.

-- 13. Org-isolated upstream issue intake records
CREATE TABLE issue_intakes (
  org_id uuid NOT NULL,
  id uuid NOT NULL,
  project_id uuid NOT NULL,
  source_kind text NOT NULL,
  external_issue_id text NOT NULL,
  issue_number text NOT NULL,
  issue_url text,
  title text NOT NULL,
  reserved_change_key text NOT NULL,
  profile text NOT NULL DEFAULT 'bugfix',
  phase text NOT NULL,
  triage_comment_id text,
  latest_issue_snapshot_sha sha256_hex,
  clarifications_left smallint NOT NULL DEFAULT 2,
  auto_impl_requested boolean NOT NULL DEFAULT false,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, project_id, source_kind, external_issue_id),
  FOREIGN KEY (org_id, project_id) REFERENCES projects(org_id, id),
  CHECK (source_kind IN ('forge_issue', 'jira', 'linear')),
  CHECK (profile IN ('bugfix', 'feature')),
  CHECK (
    phase IN (
      'triage_queued',
      'investigating',
      'awaiting_clarification',
      'spec_authoring',
      'spec_pr_open',
      'superseding',
      'spec_merged',
      'impl_dispatched',
      'closed'
    )
  ),
  CHECK (clarifications_left >= 0)
);

CREATE UNIQUE INDEX issue_intakes_active_change_key
  ON issue_intakes (org_id, project_id, reserved_change_key)
  WHERE phase <> 'closed';

ALTER TABLE issue_intakes ENABLE ROW LEVEL SECURITY;
ALTER TABLE issue_intakes FORCE ROW LEVEL SECURITY;

CREATE POLICY org_isolation_issue_intakes ON issue_intakes
  USING (org_id = current_setting('app.org_id', true)::uuid);

-- Separate implementation runs from issue-driven spec-authoring runs.
ALTER TABLE runs ADD COLUMN run_kind text NOT NULL DEFAULT 'implementation';
ALTER TABLE runs ADD COLUMN issue_intake_id uuid;
ALTER TABLE runs ALTER COLUMN spec_id DROP NOT NULL;

ALTER TABLE runs
  ADD CONSTRAINT runs_run_kind_check
  CHECK (run_kind IN ('implementation', 'spec_authoring'));

ALTER TABLE runs
  ADD CONSTRAINT runs_issue_intake_fk
  FOREIGN KEY (org_id, issue_intake_id) REFERENCES issue_intakes(org_id, id);

ALTER TABLE runs
  ADD CONSTRAINT runs_kind_targets_check
  CHECK (
    (run_kind = 'implementation' AND spec_id IS NOT NULL)
    OR
    (run_kind = 'spec_authoring' AND spec_id IS NULL AND issue_intake_id IS NOT NULL)
  );

CREATE UNIQUE INDEX runs_one_active_spec_authoring
  ON runs (org_id, issue_intake_id)
  WHERE run_kind = 'spec_authoring'
    AND state NOT IN ('published', 'failed', 'cancelled');

-- Preserve exact authoring provenance from a merged spec-authoring PR to each frozen spec.
ALTER TABLE pull_requests
  ADD CONSTRAINT pull_requests_authoring_generation_unique
  UNIQUE (org_id, project_id, run_id, generation);

ALTER TABLE specs ADD COLUMN issue_intake_id uuid;
ALTER TABLE specs ADD COLUMN authoring_run_id uuid;
ALTER TABLE specs ADD COLUMN authoring_generation integer;

ALTER TABLE specs
  ADD CONSTRAINT specs_authoring_lineage_check
  CHECK (
    (
      issue_intake_id IS NULL
      AND authoring_run_id IS NULL
      AND authoring_generation IS NULL
    )
    OR
    (
      issue_intake_id IS NOT NULL
      AND authoring_run_id IS NOT NULL
      AND authoring_generation IS NOT NULL
    )
  );

ALTER TABLE specs
  ADD CONSTRAINT specs_issue_intake_fk
  FOREIGN KEY (org_id, issue_intake_id) REFERENCES issue_intakes(org_id, id);

ALTER TABLE specs
  ADD CONSTRAINT specs_authoring_pr_fk
  FOREIGN KEY (org_id, project_id, authoring_run_id, authoring_generation)
  REFERENCES pull_requests(org_id, project_id, run_id, generation);

ALTER TABLE specs
  ADD CONSTRAINT specs_frozen_source_check
  CHECK (state <> 'frozen' OR source_sha IS NOT NULL);
