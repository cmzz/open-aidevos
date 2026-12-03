-- 21. Line-anchored human review comments for generation-bound rework
CREATE TABLE review_comments (
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL,
  generation integer NOT NULL CHECK (generation >= 1),
  file_path text NOT NULL,
  line_number integer NOT NULL CHECK (line_number >= 1),
  body text NOT NULL,
  author_subject text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id)
);

CREATE INDEX review_comments_run_generation_created
  ON review_comments (org_id, run_id, generation, created_at);

ALTER TABLE review_comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE review_comments FORCE ROW LEVEL SECURITY;

CREATE POLICY review_comments_org_isolation ON review_comments
  FOR ALL
  USING (org_id = current_setting('app.org_id', true)::uuid)
  WITH CHECK (org_id = current_setting('app.org_id', true)::uuid);

-- Upgrades from v0.1.0 may run after aidevos_app already exists. Re-grant all
-- current and future public schema capabilities without weakening FORCE RLS.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'aidevos_app') THEN
    GRANT USAGE ON SCHEMA public TO aidevos_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO aidevos_app;
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO aidevos_app;
    GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO aidevos_app;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public
      GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO aidevos_app;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public
      GRANT USAGE, SELECT ON SEQUENCES TO aidevos_app;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public
      GRANT EXECUTE ON FUNCTIONS TO aidevos_app;
  END IF;
END
$$;
