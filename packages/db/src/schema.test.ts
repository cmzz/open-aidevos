import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { getMigrationsDir, listMigrationFiles } from './index.js';

describe('@aidevos-open/db greenfield schema invariants', () => {
  it('maintains exactly 24 domain tables, zero billing tables, FORCE RLS, and issue lineage', () => {
    const files = listMigrationFiles();
    expect(files).toEqual([
      '0001_initial.sql',
      '0002_runtime_hardening.sql',
      '0003_issue_intake.sql',
      '0004_accounts_and_settings.sql',
      '0005_review_comments.sql',
      '0006_product_topology.sql',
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
    const combinedSql = `${sql1}\n${sql2}\n${sql3}\n${sql4}\n${sql5}\n${sql6}`;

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
  });
});
