-- aidevos-open PostgreSQL 16 Migration: 0008_delivery_plans.sql
-- Adds tables 30-31 (delivery_plans, delivery_plan_items) and extends issue_intakes
-- for 1 Requirement Snapshot -> N Repo-Native OpenSpec orchestration under FORCE RLS.

-- 30. Cross-Repo Delivery Plans
CREATE TABLE delivery_plans (
  org_id uuid NOT NULL REFERENCES orgs(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  product_id uuid NOT NULL,
  requirement_id uuid NOT NULL,
  snapshot_id uuid NOT NULL,
  snapshot_sha sha256_hex NOT NULL,
  unlock_mode text NOT NULL DEFAULT 'on_pr_merged'
    CHECK (unlock_mode IN ('on_pr_merged', 'on_pr_attested')),
  state text NOT NULL DEFAULT 'draft' CHECK (
    state IN ('draft', 'running', 'awaiting_merge', 'completed', 'partial_failed', 'upstream_stale', 'cancelled')
  ),
  initiated_by_user_id uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id),
  FOREIGN KEY (org_id, product_id) REFERENCES products(org_id, id),
  FOREIGN KEY (org_id, requirement_id) REFERENCES requirements(org_id, id),
  FOREIGN KEY (org_id, snapshot_id) REFERENCES requirement_snapshots(org_id, id)
);

CREATE INDEX delivery_plans_org_req_idx ON delivery_plans (org_id, requirement_id, created_at DESC);

-- 31. Delivery Plan Items (Per-Repo Wave + Pinned Upstream Refs + Lineage)
CREATE TABLE delivery_plan_items (
  org_id uuid NOT NULL REFERENCES orgs(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  plan_id uuid NOT NULL,
  project_id uuid NOT NULL,
  repo_role text NOT NULL,
  wave_index integer NOT NULL CHECK (wave_index >= 1),
  depends_on_item_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
  pinned_upstream_refs jsonb NOT NULL DEFAULT '[]'::jsonb,
  issue_intake_id uuid,
  spec_id uuid,
  impl_run_id uuid,
  state text NOT NULL DEFAULT 'pending_upstream' CHECK (
    state IN (
      'pending_upstream', 'spec_authoring', 'spec_pr_open', 'spec_ready',
      'impl_running', 'pr_open', 'merged', 'failed', 'upstream_stale', 'cancelled'
    )
  ),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, plan_id, project_id),
  FOREIGN KEY (org_id, plan_id) REFERENCES delivery_plans(org_id, id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, project_id) REFERENCES projects(org_id, id),
  FOREIGN KEY (org_id, issue_intake_id) REFERENCES issue_intakes(org_id, id),
  FOREIGN KEY (org_id, project_id, spec_id) REFERENCES specs(org_id, project_id, id),
  FOREIGN KEY (org_id, impl_run_id) REFERENCES runs(org_id, id)
);

-- Extend issue_intakes to support product_requirement as a first-class source
ALTER TABLE issue_intakes DROP CONSTRAINT IF EXISTS issue_intakes_source_kind_check;
ALTER TABLE issue_intakes ADD CONSTRAINT issue_intakes_source_kind_check
  CHECK (source_kind IN ('forge_issue', 'jira', 'linear', 'product_requirement'));
ALTER TABLE issue_intakes ADD COLUMN IF NOT EXISTS delivery_plan_item_id uuid;
ALTER TABLE issue_intakes ADD CONSTRAINT issue_intakes_plan_item_fk
  FOREIGN KEY (org_id, delivery_plan_item_id) REFERENCES delivery_plan_items(org_id, id);

ALTER TABLE delivery_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE delivery_plans FORCE ROW LEVEL SECURITY;
CREATE POLICY delivery_plans_org_isolation ON delivery_plans
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

ALTER TABLE delivery_plan_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE delivery_plan_items FORCE ROW LEVEL SECURITY;
CREATE POLICY delivery_plan_items_org_isolation ON delivery_plan_items
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'aidevos_app') THEN
    GRANT USAGE ON SCHEMA public TO aidevos_app;
    GRANT SELECT, INSERT, UPDATE, DELETE
      ON delivery_plans, delivery_plan_items
      TO aidevos_app;
  END IF;
END
$$;
