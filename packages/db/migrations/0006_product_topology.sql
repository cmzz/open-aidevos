CREATE TABLE products (
  org_id uuid NOT NULL REFERENCES orgs(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  slug text NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
  name text NOT NULL CHECK (char_length(trim(name)) > 0),
  business_line text NOT NULL DEFAULT '',
  version_policy jsonb NOT NULL DEFAULT '{}'::jsonb,
  settings jsonb NOT NULL DEFAULT '{}'::jsonb,
  archived boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, slug)
);

CREATE TABLE product_projects (
  org_id uuid NOT NULL,
  product_id uuid NOT NULL,
  project_id uuid NOT NULL,
  repo_role text NOT NULL CHECK (
    repo_role IN ('api-contract', 'backend', 'frontend', 'mobile', 'infra', 'shared-lib', 'monorepo')
  ),
  contract_paths jsonb NOT NULL DEFAULT '[]'::jsonb,
  default_workflow_slug text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, product_id, project_id),
  FOREIGN KEY (org_id, product_id)
    REFERENCES products(org_id, id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, project_id)
    REFERENCES projects(org_id, id) ON DELETE RESTRICT
);

CREATE TABLE product_repo_edges (
  org_id uuid NOT NULL,
  product_id uuid NOT NULL,
  upstream_project_id uuid NOT NULL,
  downstream_project_id uuid NOT NULL,
  contract_kind text NOT NULL DEFAULT 'api' CHECK (
    contract_kind IN ('openapi', 'protobuf', 'ts-types', 'schema', 'sdk', 'api', 'infra')
  ),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, product_id, upstream_project_id, downstream_project_id),
  CHECK (upstream_project_id <> downstream_project_id),
  FOREIGN KEY (org_id, product_id, upstream_project_id)
    REFERENCES product_projects(org_id, product_id, project_id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, product_id, downstream_project_id)
    REFERENCES product_projects(org_id, product_id, project_id) ON DELETE CASCADE
);

ALTER TABLE products ENABLE ROW LEVEL SECURITY;
ALTER TABLE products FORCE ROW LEVEL SECURITY;
ALTER TABLE product_projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE product_projects FORCE ROW LEVEL SECURITY;
ALTER TABLE product_repo_edges ENABLE ROW LEVEL SECURITY;
ALTER TABLE product_repo_edges FORCE ROW LEVEL SECURITY;

CREATE POLICY org_isolation_products ON products
  FOR ALL
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

CREATE POLICY org_isolation_product_projects ON product_projects
  FOR ALL
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

CREATE POLICY org_isolation_product_repo_edges ON product_repo_edges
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
