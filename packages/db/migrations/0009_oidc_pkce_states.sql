-- aidevos-open PostgreSQL 16 Migration: 0009_oidc_pkce_states.sql
-- Adds table 32 for short-lived browser PKCE state. This table stores only the
-- opaque state value and PKCE code verifier, never OIDC tokens or client secrets.

-- 32. Short-Lived OIDC Browser PKCE State
CREATE TABLE oidc_pkce_states (
  state text PRIMARY KEY,
  code_verifier text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);

CREATE INDEX oidc_pkce_states_expires_at_idx ON oidc_pkce_states (expires_at);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'aidevos_app') THEN
    GRANT USAGE ON SCHEMA public TO aidevos_app;
    GRANT SELECT, INSERT, DELETE ON oidc_pkce_states TO aidevos_app;
  END IF;
END
$$;
