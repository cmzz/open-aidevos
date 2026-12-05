-- aidevos-open PostgreSQL 16 Migration: 0010_v031_hardening.sql
-- v0.3.1 hardening for OIDC browser binding, delivery lineage, and daily quotas.

ALTER TABLE oidc_pkce_states
  ADD COLUMN IF NOT EXISTS browser_binding_hash text;

ALTER TABLE delivery_plan_items
  ADD COLUMN IF NOT EXISTS spec_run_id uuid,
  ADD COLUMN IF NOT EXISTS published_head_sha text,
  ADD COLUMN IF NOT EXISTS published_review_url text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'delivery_plan_items_org_spec_run_fkey'
  ) THEN
    ALTER TABLE delivery_plan_items
      ADD CONSTRAINT delivery_plan_items_org_spec_run_fkey
      FOREIGN KEY (org_id, spec_run_id)
      REFERENCES runs(org_id, id)
      ON DELETE SET NULL;
  END IF;
END
$$;

ALTER TABLE delivery_plans
  ALTER COLUMN initiated_by_user_id DROP NOT NULL;

ALTER TABLE delivery_plans
  ADD COLUMN IF NOT EXISTS initiated_by_subject text;

CREATE TABLE IF NOT EXISTS daily_token_usage (
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  usage_day date NOT NULL,
  tokens_used bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, usage_day)
);

ALTER TABLE daily_token_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE daily_token_usage FORCE ROW LEVEL SECURITY;
CREATE POLICY org_isolation_daily_token_usage ON daily_token_usage
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'aidevos_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON daily_token_usage TO aidevos_app;
  END IF;
END
$$;
