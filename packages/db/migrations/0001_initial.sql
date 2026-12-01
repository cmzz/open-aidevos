-- aidevos-open greenfield v1 initial schema (12 core tables, zero commercialization/billing)
-- Requires PostgreSQL 16+

CREATE DOMAIN git_oid AS text CHECK (VALUE ~ '^[0-9a-f]{40}([0-9a-f]{24})?$');
CREATE DOMAIN sha256_hex AS text CHECK (VALUE ~ '^[0-9a-f]{64}$');

CREATE TYPE spec_state AS ENUM ('draft', 'frozen', 'archived');
CREATE TYPE run_state AS ENUM (
  'queued',
  'running',
  'awaiting_review',
  'publishing',
  'published',
  'failed',
  'cancelled'
);
CREATE TYPE task_kind AS ENUM ('agent', 'script', 'human_gate', 'system');
CREATE TYPE task_state AS ENUM (
  'waiting',
  'ready',
  'leased',
  'running',
  'blocked',
  'succeeded',
  'failed',
  'cancelled'
);
CREATE TYPE edge_kind AS ENUM ('success', 'failure_loop');
CREATE TYPE evidence_kind AS ENUM ('candidate', 'verification', 'approval', 'attestation', 'log');
CREATE TYPE pr_state AS ENUM ('intent', 'reconciling', 'open', 'stale', 'closed', 'merged');

CREATE TABLE IF NOT EXISTS schema_migrations (
  version text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);

-- 1. Organizations (RLS root)
CREATE TABLE orgs (
  id uuid PRIMARY KEY,
  slug text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 2. Projects (1 project = 1 canonical Forge repository)
CREATE TABLE projects (
  org_id uuid NOT NULL REFERENCES orgs(id),
  id uuid NOT NULL,
  forge_kind text NOT NULL CHECK (forge_kind IN ('gitlab', 'github', 'ghe', 'gitea')),
  forge_instance text NOT NULL,
  forge_repo_id text NOT NULL,
  default_branch text NOT NULL,
  forge_secret_ref text NOT NULL,
  settings jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id),
  UNIQUE (forge_instance, forge_repo_id)
);

-- 3. OpenSpecs (versioned, immutable once frozen)
CREATE TABLE specs (
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  id uuid NOT NULL,
  change_key text NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  state spec_state NOT NULL,
  source_sha git_oid,
  bundle_sha sha256_hex NOT NULL,
  bundle_uri text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, project_id, id),
  UNIQUE (org_id, project_id, change_key, revision),
  FOREIGN KEY (org_id, project_id) REFERENCES projects(org_id, id)
);

-- 4. Declarative SOP Workflow Templates
CREATE TABLE workflow_templates (
  org_id uuid NOT NULL REFERENCES orgs(id),
  id uuid NOT NULL,
  slug text NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  definition jsonb NOT NULL,
  definition_sha sha256_hex NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, slug, version)
);

-- 5. Delivery Runs (1 OpenSpec revision -> isolated candidate generation -> verified PR/MR)
CREATE TABLE runs (
  org_id uuid NOT NULL,
  id uuid NOT NULL,
  project_id uuid NOT NULL,
  spec_id uuid NOT NULL,
  template_id uuid NOT NULL,
  request_key text NOT NULL,
  input_sha sha256_hex NOT NULL,
  target_ref text NOT NULL,
  base_sha git_oid NOT NULL,
  head_sha git_oid,
  generation integer NOT NULL DEFAULT 1 CHECK (generation > 0),
  state run_state NOT NULL DEFAULT 'queued',
  policy_snapshot jsonb NOT NULL,
  rework_left smallint NOT NULL DEFAULT 2 CHECK (rework_left >= 0),
  deadline_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, project_id, request_key),
  UNIQUE (org_id, id, project_id),
  FOREIGN KEY (org_id, project_id, spec_id) REFERENCES specs(org_id, project_id, id),
  FOREIGN KEY (org_id, template_id) REFERENCES workflow_templates(org_id, id)
);

-- 6. Executable DAG Tasks with strict lease_epoch fencing
CREATE TABLE tasks (
  org_id uuid NOT NULL,
  run_id uuid NOT NULL,
  id uuid NOT NULL,
  node_key text NOT NULL,
  generation integer NOT NULL CHECK (generation > 0),
  kind task_kind NOT NULL,
  state task_state NOT NULL,
  input jsonb NOT NULL,
  failure_code text,
  available_at timestamptz NOT NULL DEFAULT now(),
  lease_epoch bigint NOT NULL DEFAULT 0,
  lease_owner text,
  lease_until timestamptz,
  attempt_no integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL CHECK (max_attempts > 0),
  PRIMARY KEY (org_id, run_id, id),
  UNIQUE (org_id, run_id, node_key),
  FOREIGN KEY (org_id, run_id) REFERENCES runs(org_id, id),
  CHECK (attempt_no BETWEEN 0 AND max_attempts),
  CHECK (
    (state IN ('leased', 'running') AND lease_owner IS NOT NULL AND lease_until IS NOT NULL)
    OR
    (state NOT IN ('leased', 'running') AND lease_owner IS NULL AND lease_until IS NULL)
  )
);

-- 7. DAG Edges (acyclic success edges + bounded failure_loop edges)
CREATE TABLE task_edges (
  org_id uuid NOT NULL,
  run_id uuid NOT NULL,
  from_task uuid NOT NULL,
  to_task uuid NOT NULL,
  kind edge_kind NOT NULL,
  max_loops smallint NOT NULL DEFAULT 0,
  loops_used smallint NOT NULL DEFAULT 0,
  PRIMARY KEY (org_id, run_id, from_task, to_task, kind),
  FOREIGN KEY (org_id, run_id, from_task) REFERENCES tasks(org_id, run_id, id),
  FOREIGN KEY (org_id, run_id, to_task) REFERENCES tasks(org_id, run_id, id),
  CHECK (from_task <> to_task),
  CHECK (
    (kind = 'success' AND max_loops = 0)
    OR
    (kind = 'failure_loop' AND max_loops > 0)
  ),
  CHECK (loops_used BETWEEN 0 AND max_loops)
);

-- 8. Append-only Tamper-Evident Evidence Ledger (head_sha & diff_sha explicitly separated)
CREATE TABLE artifacts_evidence (
  org_id uuid NOT NULL,
  run_id uuid NOT NULL,
  id uuid NOT NULL,
  task_id uuid NOT NULL,
  generation integer NOT NULL,
  lease_epoch bigint NOT NULL,
  kind evidence_kind NOT NULL,
  slot text NOT NULL,
  head_sha git_oid,
  diff_sha sha256_hex,
  object_sha sha256_hex NOT NULL,
  object_uri text NOT NULL,
  envelope jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, run_id, id),
  UNIQUE (org_id, run_id, generation, id),
  UNIQUE (org_id, run_id, task_id, generation, lease_epoch, kind, slot),
  FOREIGN KEY (org_id, run_id, task_id) REFERENCES tasks(org_id, run_id, id),
  CHECK (kind = 'log' OR (head_sha IS NOT NULL AND diff_sha IS NOT NULL)),
  CHECK (kind <> 'attestation' OR envelope IS NOT NULL)
);

-- 9. Idempotent Pull Requests / Merge Requests bound to Signed Attestation
CREATE TABLE pull_requests (
  org_id uuid NOT NULL,
  run_id uuid NOT NULL,
  generation integer NOT NULL,
  project_id uuid NOT NULL,
  attestation_id uuid NOT NULL,
  operation_key text NOT NULL,
  source_ref text NOT NULL,
  target_ref text NOT NULL,
  base_sha git_oid NOT NULL,
  head_sha git_oid NOT NULL,
  external_id text,
  url text,
  state pr_state NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, run_id, generation),
  UNIQUE (org_id, operation_key),
  UNIQUE (org_id, project_id, source_ref),
  FOREIGN KEY (org_id, run_id, project_id) REFERENCES runs(org_id, id, project_id),
  FOREIGN KEY (org_id, run_id, generation, attestation_id)
    REFERENCES artifacts_evidence(org_id, run_id, generation, id),
  CHECK (state NOT IN ('open', 'stale', 'merged') OR external_id IS NOT NULL)
);

-- 10. Append-only Audit Trail
CREATE TABLE audit_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id uuid NOT NULL REFERENCES orgs(id),
  run_id uuid,
  event_key text NOT NULL,
  event_type text NOT NULL,
  actor_subject text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, event_key),
  FOREIGN KEY (org_id, run_id) REFERENCES runs(org_id, id)
);

-- 11. Pure Engineering Capacity Quota Policies (zero commercial/billing fields)
CREATE TABLE quota_policies (
  org_id uuid PRIMARY KEY REFERENCES orgs(id),
  max_active_tasks integer NOT NULL CHECK (max_active_tasks > 0),
  max_queued_runs integer NOT NULL CHECK (max_queued_runs > 0),
  max_run_seconds integer NOT NULL CHECK (max_run_seconds > 0),
  max_cpu_millis integer NOT NULL CHECK (max_cpu_millis > 0),
  max_memory_mib integer NOT NULL CHECK (max_memory_mib > 0)
);

-- 12. Explicit Shared Resource Locks
CREATE TABLE resource_locks (
  org_id uuid NOT NULL,
  lock_key text NOT NULL,
  run_id uuid NOT NULL,
  task_id uuid NOT NULL,
  lease_epoch bigint NOT NULL,
  lease_until timestamptz NOT NULL,
  PRIMARY KEY (org_id, lock_key),
  FOREIGN KEY (org_id, run_id, task_id) REFERENCES tasks(org_id, run_id, id)
);

-- Scheduling & Idempotency Indexes
CREATE INDEX tasks_ready ON tasks (org_id, available_at, run_id, id)
  WHERE state = 'ready';
CREATE INDEX tasks_expiring ON tasks (lease_until)
  WHERE state IN ('leased', 'running');
CREATE UNIQUE INDEX prs_external ON pull_requests (org_id, project_id, external_id)
  WHERE external_id IS NOT NULL;
CREATE UNIQUE INDEX prs_one_active ON pull_requests (org_id, run_id)
  WHERE state IN ('intent', 'reconciling', 'open', 'stale');

-- Append-Only Immutability Triggers on Evidence & Audit Tables
CREATE OR REPLACE FUNCTION prevent_append_only_mutation()
RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Table % is append-only; % is forbidden', TG_TABLE_NAME, TG_OP;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER artifacts_evidence_append_only
  BEFORE UPDATE OR DELETE ON artifacts_evidence
  FOR EACH ROW EXECUTE FUNCTION prevent_append_only_mutation();

CREATE TRIGGER audit_events_append_only
  BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION prevent_append_only_mutation();

-- Organization Row-Level Security (RLS)
ALTER TABLE projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE specs ENABLE ROW LEVEL SECURITY;
ALTER TABLE workflow_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE task_edges ENABLE ROW LEVEL SECURITY;
ALTER TABLE artifacts_evidence ENABLE ROW LEVEL SECURITY;
ALTER TABLE pull_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE quota_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE resource_locks ENABLE ROW LEVEL SECURITY;

CREATE POLICY org_isolation_projects ON projects
  USING (org_id = current_setting('app.org_id', true)::uuid);
CREATE POLICY org_isolation_specs ON specs
  USING (org_id = current_setting('app.org_id', true)::uuid);
CREATE POLICY org_isolation_templates ON workflow_templates
  USING (org_id = current_setting('app.org_id', true)::uuid);
CREATE POLICY org_isolation_runs ON runs
  USING (org_id = current_setting('app.org_id', true)::uuid);
CREATE POLICY org_isolation_tasks ON tasks
  USING (org_id = current_setting('app.org_id', true)::uuid);
CREATE POLICY org_isolation_edges ON task_edges
  USING (org_id = current_setting('app.org_id', true)::uuid);
CREATE POLICY org_isolation_evidence ON artifacts_evidence
  USING (org_id = current_setting('app.org_id', true)::uuid);
CREATE POLICY org_isolation_prs ON pull_requests
  USING (org_id = current_setting('app.org_id', true)::uuid);
CREATE POLICY org_isolation_audit ON audit_events
  USING (org_id = current_setting('app.org_id', true)::uuid);
CREATE POLICY org_isolation_quotas ON quota_policies
  USING (org_id = current_setting('app.org_id', true)::uuid);
CREATE POLICY org_isolation_locks ON resource_locks
  USING (org_id = current_setting('app.org_id', true)::uuid);
