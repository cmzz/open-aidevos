CREATE TABLE requirements (
  org_id uuid NOT NULL,
  product_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  slug text NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
  status text NOT NULL DEFAULT 'draft' CHECK (
    status IN ('draft', 'in_review', 'confirmed', 'in_delivery', 'delivered', 'archived')
  ),
  latest_version_label text,
  latest_snapshot_id uuid,
  confirmed_snapshot_id uuid,
  archived boolean NOT NULL DEFAULT false,
  notes text NOT NULL DEFAULT '',
  module text NOT NULL DEFAULT '',
  business_tags jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (
    jsonb_typeof(business_tags) = 'array'
  ),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, slug),
  FOREIGN KEY (org_id, product_id) REFERENCES products(org_id, id) ON DELETE CASCADE,
  CHECK (status <> 'archived' OR archived)
);

CREATE TABLE requirement_snapshots (
  org_id uuid NOT NULL,
  requirement_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  request_id text NOT NULL CHECK (char_length(request_id) BETWEEN 1 AND 200),
  version_label text NOT NULL CHECK (char_length(version_label) BETWEEN 1 AND 100),
  base_snapshot_id uuid,
  snapshot_sha sha256_hex NOT NULL,
  manifest_uri text NOT NULL,
  ai_context_uri text NOT NULL DEFAULT '',
  entry_prd_path text NOT NULL,
  entry_demo_path text NOT NULL DEFAULT '',
  files_manifest jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (
    jsonb_typeof(files_manifest) = 'array'
  ),
  change_summary text NOT NULL DEFAULT '',
  change_reason text NOT NULL DEFAULT '',
  source text NOT NULL DEFAULT 'api' CHECK (source IN ('cli', 'web', 'api', 'import')),
  warnings jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(warnings) = 'array'),
  changed_sections jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (
    jsonb_typeof(changed_sections) = 'array'
  ),
  submitted_by_user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, requirement_id, id),
  UNIQUE (org_id, id, snapshot_sha),
  UNIQUE (org_id, requirement_id, request_id),
  FOREIGN KEY (org_id, requirement_id) REFERENCES requirements(org_id, id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, submitted_by_user_id) REFERENCES org_memberships(org_id, user_id),
  FOREIGN KEY (org_id, requirement_id, base_snapshot_id)
    REFERENCES requirement_snapshots(org_id, requirement_id, id),
  CHECK (base_snapshot_id IS NULL OR base_snapshot_id <> id)
);

CREATE TABLE requirement_confirmations (
  org_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  snapshot_id uuid NOT NULL,
  snapshot_sha sha256_hex NOT NULL,
  actor_user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, snapshot_id, actor_user_id),
  FOREIGN KEY (org_id, snapshot_id, snapshot_sha)
    REFERENCES requirement_snapshots(org_id, id, snapshot_sha),
  FOREIGN KEY (org_id, actor_user_id) REFERENCES org_memberships(org_id, user_id)
);

CREATE TABLE requirement_defects (
  org_id uuid NOT NULL,
  requirement_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  snapshot_id uuid,
  title text NOT NULL CHECK (char_length(trim(title)) > 0),
  description text NOT NULL DEFAULT '',
  priority text NOT NULL DEFAULT 'P2' CHECK (priority IN ('P0', 'P1', 'P2', 'P3')),
  status text NOT NULL DEFAULT 'open' CHECK (
    status IN ('open', 'in_progress', 'resolved', 'closed')
  ),
  attachments jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (
    jsonb_typeof(attachments) = 'array'
    AND jsonb_array_length(attachments) <= 8
  ),
  linked_issue_intake_id uuid,
  created_by_user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id),
  FOREIGN KEY (org_id, requirement_id) REFERENCES requirements(org_id, id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, requirement_id, snapshot_id)
    REFERENCES requirement_snapshots(org_id, requirement_id, id),
  FOREIGN KEY (org_id, linked_issue_intake_id) REFERENCES issue_intakes(org_id, id),
  FOREIGN KEY (org_id, created_by_user_id) REFERENCES org_memberships(org_id, user_id)
);

CREATE TABLE requirement_comments (
  org_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  target_kind text NOT NULL CHECK (target_kind IN ('snapshot_section', 'defect')),
  snapshot_id uuid,
  requirement_id uuid NOT NULL,
  defect_id uuid,
  parent_id uuid,
  document_path text NOT NULL DEFAULT '',
  section_anchor text NOT NULL DEFAULT '',
  section_title text NOT NULL DEFAULT '',
  quote text NOT NULL DEFAULT '' CHECK (char_length(quote) <= 2000),
  body text NOT NULL CHECK (char_length(trim(body)) > 0),
  attachments jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (
    jsonb_typeof(attachments) = 'array'
  ),
  resolved boolean NOT NULL DEFAULT false,
  resolved_by_user_id uuid,
  resolved_at timestamptz,
  author_user_id uuid NOT NULL,
  edited_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id),
  FOREIGN KEY (org_id, requirement_id) REFERENCES requirements(org_id, id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, requirement_id, snapshot_id)
    REFERENCES requirement_snapshots(org_id, requirement_id, id),
  FOREIGN KEY (org_id, defect_id) REFERENCES requirement_defects(org_id, id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, parent_id) REFERENCES requirement_comments(org_id, id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, resolved_by_user_id) REFERENCES org_memberships(org_id, user_id),
  FOREIGN KEY (org_id, author_user_id) REFERENCES org_memberships(org_id, user_id),
  CHECK (
    (
      target_kind = 'snapshot_section'
      AND snapshot_id IS NOT NULL
      AND defect_id IS NULL
    )
    OR
    (
      target_kind = 'defect'
      AND defect_id IS NOT NULL
      AND snapshot_id IS NULL
    )
  ),
  CHECK (parent_id IS NULL OR target_kind = 'snapshot_section'),
  CHECK (parent_id IS NULL OR (quote = '' AND resolved = false)),
  CHECK (
    (
      resolved = false
      AND resolved_by_user_id IS NULL
      AND resolved_at IS NULL
    )
    OR
    (
      resolved = true
      AND resolved_by_user_id IS NOT NULL
      AND resolved_at IS NOT NULL
    )
  )
);

ALTER TABLE requirements
  ADD CONSTRAINT requirements_latest_snapshot_fk
  FOREIGN KEY (org_id, id, latest_snapshot_id)
  REFERENCES requirement_snapshots(org_id, requirement_id, id);

ALTER TABLE requirements
  ADD CONSTRAINT requirements_confirmed_snapshot_fk
  FOREIGN KEY (org_id, id, confirmed_snapshot_id)
  REFERENCES requirement_snapshots(org_id, requirement_id, id);

CREATE TRIGGER requirement_snapshots_append_only
  BEFORE UPDATE OR DELETE ON requirement_snapshots
  FOR EACH ROW EXECUTE FUNCTION prevent_append_only_mutation();

CREATE TRIGGER requirement_confirmations_append_only
  BEFORE UPDATE OR DELETE ON requirement_confirmations
  FOR EACH ROW EXECUTE FUNCTION prevent_append_only_mutation();

ALTER TABLE requirements ENABLE ROW LEVEL SECURITY;
ALTER TABLE requirements FORCE ROW LEVEL SECURITY;
ALTER TABLE requirement_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE requirement_snapshots FORCE ROW LEVEL SECURITY;
ALTER TABLE requirement_confirmations ENABLE ROW LEVEL SECURITY;
ALTER TABLE requirement_confirmations FORCE ROW LEVEL SECURITY;
ALTER TABLE requirement_defects ENABLE ROW LEVEL SECURITY;
ALTER TABLE requirement_defects FORCE ROW LEVEL SECURITY;
ALTER TABLE requirement_comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE requirement_comments FORCE ROW LEVEL SECURITY;

CREATE POLICY org_isolation_requirements ON requirements
  FOR ALL
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

CREATE POLICY org_isolation_requirement_snapshots ON requirement_snapshots
  FOR ALL
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

CREATE POLICY org_isolation_requirement_confirmations ON requirement_confirmations
  FOR ALL
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

CREATE POLICY org_isolation_requirement_defects ON requirement_defects
  FOR ALL
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

CREATE POLICY org_isolation_requirement_comments ON requirement_comments
  FOR ALL
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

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
