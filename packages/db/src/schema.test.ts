import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { getMigrationsDir, listMigrationFiles } from './index.js';

describe('@aidevos-open/db greenfield schema invariants', () => {
  it('starts cleanly from 0001_initial.sql with exactly 12 domain tables and zero billing tables', () => {
    const files = listMigrationFiles();
    expect(files).toEqual(['0001_initial.sql']);

    const sql = fs.readFileSync(path.join(getMigrationsDir(), '0001_initial.sql'), 'utf8');
    const createdTables = [...sql.matchAll(/CREATE TABLE\s+(?:IF NOT EXISTS\s+)?([a-z_]+)\s*\(/g)].map((m) => m[1]);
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

    expect(sql).not.toMatch(/billing_|payment_intents|delivery_packages|delivery_reservations/i);
    expect(sql).toMatch(/ENABLE ROW LEVEL SECURITY/);
    expect(sql).toMatch(/prevent_append_only_mutation/);
  });
});
