-- Accounts, sessions, PATs, RBAC memberships, and secret-reference settings.

-- 14. Local and federated users
CREATE TABLE users (
  id uuid PRIMARY KEY,
  email text NOT NULL UNIQUE,
  display_name text NOT NULL,
  password_hash text,
  status text NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status IN ('active', 'disabled')),
  CHECK (password_hash IS NULL OR password_hash LIKE 'scrypt$%')
);

-- 15. OIDC identity links, never containing tokens or credentials
CREATE TABLE user_identities (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider text NOT NULL,
  subject text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, provider, subject),
  UNIQUE (provider, subject)
);

-- 16. Organization RBAC membership
CREATE TABLE org_memberships (
  org_id uuid NOT NULL REFERENCES orgs(id),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, user_id),
  CHECK (role IN ('owner', 'maintainer', 'reviewer', 'viewer'))
);

-- 17. Session records contain only SHA-256 session-token digests
CREATE TABLE sessions (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  active_org_id uuid REFERENCES orgs(id),
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now()
);

-- 18. PAT records contain only SHA-256 token digests
CREATE TABLE api_tokens (
  org_id uuid NOT NULL REFERENCES orgs(id),
  id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name text NOT NULL,
  token_hash text NOT NULL CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  role text NOT NULL,
  expires_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, user_id, name),
  UNIQUE (token_hash),
  CHECK (role IN ('owner', 'maintainer', 'reviewer', 'viewer'))
);

-- 19. Organization settings
CREATE TABLE org_settings (
  org_id uuid PRIMARY KEY REFERENCES orgs(id),
  settings jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_by uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 20. Tracker connections keep only secret references, never secret values
CREATE TABLE tracker_connections (
  org_id uuid NOT NULL REFERENCES orgs(id),
  id uuid NOT NULL,
  tracker_kind text NOT NULL,
  name text NOT NULL,
  base_url text NOT NULL,
  secret_ref text NOT NULL,
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, name),
  CHECK (tracker_kind IN ('jira', 'linear', 'github', 'gitlab', 'gitea')),
  CHECK (secret_ref ~ '^(env|vault|kms)://[^[:space:]]+$')
);

CREATE INDEX sessions_user_id ON sessions (user_id);
CREATE INDEX sessions_active_org_id ON sessions (active_org_id);
CREATE INDEX api_tokens_user_id ON api_tokens (org_id, user_id);
CREATE INDEX org_memberships_user_id ON org_memberships (user_id);

ALTER TABLE org_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE org_memberships FORCE ROW LEVEL SECURITY;
ALTER TABLE api_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE api_tokens FORCE ROW LEVEL SECURITY;
ALTER TABLE org_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE org_settings FORCE ROW LEVEL SECURITY;
ALTER TABLE tracker_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE tracker_connections FORCE ROW LEVEL SECURITY;

CREATE POLICY org_isolation_org_memberships ON org_memberships
  FOR ALL
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

CREATE POLICY org_isolation_api_tokens ON api_tokens
  FOR ALL
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

CREATE POLICY org_isolation_org_settings ON org_settings
  FOR ALL
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

CREATE POLICY org_isolation_tracker_connections ON tracker_connections
  FOR ALL
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

-- Narrow global lookups are limited to callers presenting the exact SHA-256
-- digest or requesting their own memberships. Org-scoped reads/writes remain
-- protected by the FORCE RLS policies above.
CREATE FUNCTION lookup_api_token_by_hash(p_token_hash text)
RETURNS TABLE (
  org_id uuid,
  id uuid,
  user_id uuid,
  name text,
  role text,
  expires_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz,
  last_used_at timestamptz
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
STABLE
AS $$
  SELECT
    t.org_id,
    t.id,
    t.user_id,
    t.name,
    t.role,
    t.expires_at,
    t.revoked_at,
    t.created_at,
    t.last_used_at
  FROM api_tokens t
  WHERE t.token_hash = p_token_hash;
$$;

CREATE FUNCTION list_org_memberships_for_user(p_user_id uuid)
RETURNS TABLE (
  org_id uuid,
  user_id uuid,
  role text,
  created_at timestamptz,
  updated_at timestamptz
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
STABLE
AS $$
  SELECT m.org_id, m.user_id, m.role, m.created_at, m.updated_at
  FROM org_memberships m
  WHERE m.user_id = p_user_id
    AND p_user_id = NULLIF(current_setting('app.user_id', true), '')::uuid;
$$;
