-- aidevos-open 010 runtime hardening migration
-- Keeps the exact 12 domain tables while fixing production RLS, PR rebase uniqueness,
-- spec metadata persistence, and NOBYPASSRLS webhook project resolution.

-- 1. Exclude 'stale' from prs_one_active so generation + 1 auto-rebase can open a new PR intent
-- while keeping strict uniqueness across active states ('intent', 'reconciling', 'open').
DROP INDEX IF EXISTS prs_one_active;
CREATE UNIQUE INDEX prs_one_active ON pull_requests (org_id, run_id)
  WHERE state IN ('intent', 'reconciling', 'open');

-- 2. Persist lossless spec metadata & run/task runtime fields inside existing tables
ALTER TABLE specs ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE runs ADD COLUMN IF NOT EXISTS diff_sha sha256_hex;
ALTER TABLE runs ADD COLUMN IF NOT EXISTS source_ref text;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS output jsonb;

-- 3. Enforce FORCE ROW LEVEL SECURITY across all 11 org-scoped tables
ALTER TABLE projects FORCE ROW LEVEL SECURITY;
ALTER TABLE specs FORCE ROW LEVEL SECURITY;
ALTER TABLE workflow_templates FORCE ROW LEVEL SECURITY;
ALTER TABLE runs FORCE ROW LEVEL SECURITY;
ALTER TABLE tasks FORCE ROW LEVEL SECURITY;
ALTER TABLE task_edges FORCE ROW LEVEL SECURITY;
ALTER TABLE artifacts_evidence FORCE ROW LEVEL SECURITY;
ALTER TABLE pull_requests FORCE ROW LEVEL SECURITY;
ALTER TABLE audit_events FORCE ROW LEVEL SECURITY;
ALTER TABLE quota_policies FORCE ROW LEVEL SECURITY;
ALTER TABLE resource_locks FORCE ROW LEVEL SECURITY;

-- 4. Narrow SECURITY DEFINER lookup for signed webhook ingress under NOBYPASSRLS roles
CREATE OR REPLACE FUNCTION resolve_project_by_forge_repo(
  p_forge_kind text,
  p_forge_instance text,
  p_forge_repo_id text
)
RETURNS TABLE (
  org_id uuid,
  id uuid,
  forge_kind text,
  forge_instance text,
  forge_repo_id text,
  default_branch text,
  forge_secret_ref text,
  settings jsonb
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    p.org_id,
    p.id,
    p.forge_kind,
    p.forge_instance,
    p.forge_repo_id,
    p.default_branch,
    p.forge_secret_ref,
    p.settings
  FROM projects p
  WHERE p.forge_kind = p_forge_kind
    AND p.forge_instance = p_forge_instance
    AND p.forge_repo_id = p_forge_repo_id
  LIMIT 1;
$$;
