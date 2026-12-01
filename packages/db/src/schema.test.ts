import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { getMigrationsDir, listMigrationFiles } from './index.js';

describe('@aidevos-open/db greenfield schema invariants', () => {
  it('maintains exactly 12 domain tables, zero billing tables, FORCE RLS, and stale-safe PR uniqueness', () => {
    const files = listMigrationFiles();
    expect(files).toEqual(['0001_initial.sql', '0002_runtime_hardening.sql']);

    const sql1 = fs.readFileSync(path.join(getMigrationsDir(), '0001_initial.sql'), 'utf8');
    const sql2 = fs.readFileSync(path.join(getMigrationsDir(), '0002_runtime_hardening.sql'), 'utf8');
    const combinedSql = `${sql1}\n${sql2}`;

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
    ]);

    expect(combinedSql).not.toMatch(/billing_|payment_intents|delivery_packages|delivery_reservations/i);
    expect(sql1).toMatch(/ENABLE ROW LEVEL SECURITY/);
    expect(sql1).toMatch(/prevent_append_only_mutation/);
    expect(sql2).toMatch(/FORCE ROW LEVEL SECURITY/);
    expect(sql2).toMatch(/WHERE state IN \('intent', 'reconciling', 'open'\)/);
    expect(sql2).toMatch(/resolve_project_by_forge_repo/);
  });
});
