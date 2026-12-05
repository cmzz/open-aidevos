import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { getMigrationsDir, listMigrationFiles } from './index.js';

describe('@aidevos-open/db greenfield schema invariants', () => {
  it('maintains exactly 33 domain tables, zero billing tables, FORCE RLS, and requirement/plan invariants', () => {
    const files = listMigrationFiles();
    expect(files).toEqual([
      '0001_initial.sql',
      '0002_runtime_hardening.sql',
      '0003_issue_intake.sql',
      '0004_accounts_and_settings.sql',
      '0005_review_comments.sql',
      '0006_product_topology.sql',
      '0007_requirement_delivery.sql',
      '0008_delivery_plans.sql',
      '0009_oidc_pkce_states.sql',
      '0010_v031_hardening.sql',
    ]);

    const sql1 = fs.readFileSync(path.join(getMigrationsDir(), '0001_initial.sql'), 'utf8');
    const sql2 = fs.readFileSync(path.join(getMigrationsDir(), '0002_runtime_hardening.sql'), 'utf8');
    const sql3 = fs.readFileSync(path.join(getMigrationsDir(), '0003_issue_intake.sql'), 'utf8');
    const sql4 = fs.readFileSync(
      path.join(getMigrationsDir(), '0004_accounts_and_settings.sql'),
      'utf8',
    );
    const sql5 = fs.readFileSync(
      path.join(getMigrationsDir(), '0005_review_comments.sql'),
      'utf8',
    );
    const sql6 = fs.readFileSync(
      path.join(getMigrationsDir(), '0006_product_topology.sql'),
      'utf8',
    );
    const sql7 = fs.readFileSync(
      path.join(getMigrationsDir(), '0007_requirement_delivery.sql'),
      'utf8',
    );
    const sql8 = fs.readFileSync(
      path.join(getMigrationsDir(), '0008_delivery_plans.sql'),
      'utf8',
    );
    const sql9 = fs.readFileSync(
      path.join(getMigrationsDir(), '0009_oidc_pkce_states.sql'),
      'utf8',
    );
    const sql10 = fs.readFileSync(
      path.join(getMigrationsDir(), '0010_v031_hardening.sql'),
      'utf8',
    );
    const combinedSql = `${sql1}\n${sql2}\n${sql3}\n${sql4}\n${sql5}\n${sql6}\n${sql7}\n${sql8}\n${sql9}\n${sql10}`;

    const createdTables = [...combinedSql.matchAll(/CREATE TABLE\s+(?:IF NOT EXISTS\s+)?([a-z_]+)\s*\(/g)].map(
      (m) => m[1],
    );
    const domainTables = createdTables.filter((t) => t !== 'schema_migrations');

    expect(domainTables).toEqual([
      'orgs',
      'projects',
      'specs',
      'workflow_templates',
      'runs',
      'tasks',
      'task_edges',
      'artifacts_evidence',
      'pull_requests',
      'audit_events',
      'quota_policies',
      'resource_locks',
      'issue_intakes',
      'users',
      'user_identities',
      'org_memberships',
      'sessions',
      'api_tokens',
      'org_settings',
      'tracker_connections',
      'review_comments',
      'products',
      'product_projects',
      'product_repo_edges',
      'requirements',
      'requirement_snapshots',
      'requirement_confirmations',
      'requirement_defects',
      'requirement_comments',
      'delivery_plans',
      'delivery_plan_items',
      'oidc_pkce_states',
      'daily_token_usage',
    ]);

    expect(combinedSql).not.toMatch(/billing_|payment_intents|delivery_packages|delivery_reservations/i);
    expect(sql1).toMatch(/ENABLE ROW LEVEL SECURITY/);
    expect(sql1).toMatch(/prevent_append_only_mutation/);
    expect(sql2).toMatch(/FORCE ROW LEVEL SECURITY/);
    expect(sql2).toMatch(/WHERE state IN \('intent', 'reconciling', 'open'\)/);
    expect(sql2).toMatch(/resolve_project_by_forge_repo/);
    expect(sql3).toMatch(/CREATE TABLE issue_intakes \(/);
    expect(sql3).toMatch(/UNIQUE \(org_id, project_id, source_kind, external_issue_id\)/);
    expect(sql3).toMatch(
      /CREATE UNIQUE INDEX issue_intakes_active_change_key\s+ON issue_intakes \(org_id, project_id, reserved_change_key\)\s+WHERE phase <> 'closed'/,
    );
    expect(sql3).toMatch(/ALTER TABLE issue_intakes ENABLE ROW LEVEL SECURITY/);
    expect(sql3).toMatch(/ALTER TABLE issue_intakes FORCE ROW LEVEL SECURITY/);
    expect(sql3).toMatch(/CREATE POLICY org_isolation_issue_intakes ON issue_intakes/);
    expect(sql3).toMatch(/ALTER TABLE runs ALTER COLUMN spec_id DROP NOT NULL/);
    expect(sql3).toMatch(
      /\(run_kind = 'implementation' AND spec_id IS NOT NULL\)\s+OR\s+\(run_kind = 'spec_authoring' AND spec_id IS NULL AND issue_intake_id IS NOT NULL\)/,
    );
    expect(sql3).toMatch(
      /CREATE UNIQUE INDEX runs_one_active_spec_authoring\s+ON runs \(org_id, issue_intake_id\)\s+WHERE run_kind = 'spec_authoring'\s+AND state NOT IN \('published', 'failed', 'cancelled'\)/,
    );
    expect(sql3).toMatch(/UNIQUE \(org_id, project_id, run_id, generation\)/);
    expect(sql3).toMatch(/FOREIGN KEY \(org_id, project_id, authoring_run_id, authoring_generation\)/);
    expect(sql3).toMatch(/CHECK \(state <> 'frozen' OR source_sha IS NOT NULL\)/);

    const orgScopedTables = [
      'org_memberships',
      'api_tokens',
      'org_settings',
      'tracker_connections',
    ];
    for (const table of orgScopedTables) {
      expect(sql4).toMatch(
        new RegExp(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`),
      );
      expect(sql4).toMatch(
        new RegExp(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`),
      );
      expect(sql4).toMatch(
        new RegExp(`CREATE POLICY org_isolation_${table} ON ${table}`),
      );
    }
    expect(sql4).toMatch(
      /org_id = NULLIF\(current_setting\('app\.org_id', true\), ''\)::uuid/,
    );
    expect(sql4).toMatch(/token_hash text NOT NULL UNIQUE CHECK/);
    expect(sql4).toMatch(/password_hash text/);
    expect(sql4).toMatch(/secret_ref text NOT NULL/);
    expect(sql5).toMatch(/CREATE TABLE review_comments \(/);
    expect(sql5).toMatch(/ALTER TABLE review_comments ENABLE ROW LEVEL SECURITY/);
    expect(sql5).toMatch(/ALTER TABLE review_comments FORCE ROW LEVEL SECURITY/);
    expect(sql5).toMatch(/CREATE POLICY review_comments_org_isolation ON review_comments/);
    expect(sql5).toMatch(/GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO aidevos_app/);
    expect(sql5).toMatch(/ALTER DEFAULT PRIVILEGES IN SCHEMA public/);

    const productTables = [
      'products',
      'product_projects',
      'product_repo_edges',
    ];
    for (const table of productTables) {
      expect(sql6).toMatch(new RegExp(`CREATE TABLE ${table} \\(`));
      expect(sql6).toMatch(new RegExp(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`));
      expect(sql6).toMatch(new RegExp(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`));
    }
    expect(sql6).toMatch(/PRIMARY KEY \(org_id, id\)/);
    expect(sql6).toMatch(/PRIMARY KEY \(org_id, product_id, project_id\)/);
    expect(sql6).toMatch(
      /PRIMARY KEY \(org_id, product_id, upstream_project_id, downstream_project_id\)/,
    );
    expect(sql6).toMatch(/CHECK \(upstream_project_id <> downstream_project_id\)/);
    expect(sql6).toMatch(/CREATE POLICY org_isolation_products ON products/);
    expect(sql6).toMatch(/CREATE POLICY org_isolation_product_projects ON product_projects/);
    expect(sql6).toMatch(/CREATE POLICY org_isolation_product_repo_edges ON product_repo_edges/);
    expect(sql6).toMatch(
      /org_id = NULLIF\(current_setting\('app\.org_id', true\), ''\)::uuid/,
    );
    expect(sql6).toMatch(/IF EXISTS \(SELECT 1 FROM pg_roles WHERE rolname = 'aidevos_app'\)/);
    expect(sql6).toMatch(/GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO aidevos_app/);

    const requirementTables = [
      'requirements',
      'requirement_snapshots',
      'requirement_confirmations',
      'requirement_defects',
      'requirement_comments',
    ];
    for (const table of requirementTables) {
      expect(sql7).toMatch(new RegExp(`CREATE TABLE ${table} \\(`));
      expect(sql7).toMatch(new RegExp(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`));
      expect(sql7).toMatch(new RegExp(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`));
      expect(sql7).toMatch(new RegExp(`CREATE POLICY org_isolation_${table} ON ${table}`));
      expect(sql7).toMatch(new RegExp(`PRIMARY KEY \\(org_id, id\\)`));
    }
    expect(sql7).toMatch(
      /UNIQUE \(org_id, requirement_id, request_id\)/,
    );
    expect(sql7).toMatch(/snapshot_sha sha256_hex NOT NULL/);
    expect(sql7).toMatch(
      /CREATE TRIGGER requirement_snapshots_append_only\s+BEFORE UPDATE OR DELETE ON requirement_snapshots\s+FOR EACH ROW EXECUTE FUNCTION prevent_append_only_mutation\(\)/,
    );
    expect(sql7).toMatch(
      /CREATE TRIGGER requirement_confirmations_append_only\s+BEFORE UPDATE OR DELETE ON requirement_confirmations\s+FOR EACH ROW EXECUTE FUNCTION prevent_append_only_mutation\(\)/,
    );
    expect(sql7).toMatch(
      /target_kind = 'snapshot_section'\s+AND snapshot_id IS NOT NULL\s+AND defect_id IS NULL/,
    );
    expect(sql7).toMatch(
      /target_kind = 'defect'\s+AND defect_id IS NOT NULL\s+AND snapshot_id IS NULL/,
    );
    expect(sql7).toMatch(/CHECK \(parent_id IS NULL OR target_kind = 'snapshot_section'\)/);
    expect(sql7).toMatch(
      /CHECK \(parent_id IS NULL OR \(quote = '' AND resolved = false\)\)/,
    );
    expect(sql7).toMatch(
      /FOREIGN KEY \(org_id, linked_issue_intake_id\) REFERENCES issue_intakes\(org_id, id\)/,
    );
    expect(sql7).toMatch(
      /org_id = NULLIF\(current_setting\('app\.org_id', true\), ''\)::uuid/,
    );
    expect(sql7).toMatch(
      /GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO aidevos_app/,
    );
    expect(sql9).toMatch(/CREATE TABLE oidc_pkce_states \(/);
    expect(sql9).toMatch(/state text PRIMARY KEY/);
    expect(sql9).toMatch(/code_verifier text NOT NULL/);
    expect(sql9).toMatch(/created_at timestamptz NOT NULL DEFAULT now\(\)/);
    expect(sql9).toMatch(/expires_at timestamptz NOT NULL/);
    expect(sql9).toMatch(/CREATE INDEX oidc_pkce_states_expires_at_idx ON oidc_pkce_states \(expires_at\)/);
    expect(sql9).not.toMatch(/\b(access_token|refresh_token|id_token|client_secret)\s+text/);
    expect(sql9).toMatch(/GRANT SELECT, INSERT, DELETE ON oidc_pkce_states TO aidevos_app/);
    expect(sql10).toMatch(/browser_binding_hash text/);
    expect(sql10).toMatch(
      /FOREIGN KEY \(org_id, spec_run_id\)\s+REFERENCES runs\(org_id, id\)\s+ON DELETE SET NULL/,
    );
    expect(sql10).toMatch(/published_head_sha text/);
    expect(sql10).toMatch(/published_review_url text/);
    expect(sql10).toMatch(/ALTER TABLE delivery_plans\s+ALTER COLUMN initiated_by_user_id DROP NOT NULL/);
    expect(sql10).toMatch(/initiated_by_subject text/);
    expect(sql10).toMatch(/CREATE TABLE IF NOT EXISTS daily_token_usage \(/);
    expect(sql10).toMatch(/ALTER TABLE daily_token_usage ENABLE ROW LEVEL SECURITY/);
    expect(sql10).toMatch(/ALTER TABLE daily_token_usage FORCE ROW LEVEL SECURITY/);
    expect(sql10).toMatch(/CREATE POLICY org_isolation_daily_token_usage ON daily_token_usage/);
    expect(sql10).toMatch(/GRANT SELECT, INSERT, UPDATE, DELETE ON daily_token_usage TO aidevos_app/);
  });
});
