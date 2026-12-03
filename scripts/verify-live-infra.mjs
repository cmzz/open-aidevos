import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import { createDbPool, PgOrchestrationRepository, runMigrations, withOrgTransaction } from '../packages/db/dist/index.js';
import { DockerSandboxProvider, reapOrphanSandboxes } from '../packages/sandbox/dist/index.js';

const PG_CONTAINER = `aidevos-open-live-pg-${Date.now()}`;
const PG_PORT = 55499;
const ADMIN_URL = `postgres://aidevos:aidevos@127.0.0.1:${PG_PORT}/aidevos_open`;
const APP_URL = `postgres://aidevos_app:aidevos_app@127.0.0.1:${PG_PORT}/aidevos_open`;

function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

async function waitForPg(url) {
  for (let i = 0; i < 40; i += 1) {
    const pool = createDbPool(url);
    try {
      await pool.query('SELECT 1');
      await pool.end();
      return;
    } catch {
      await pool.end().catch(() => undefined);
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  throw new Error('PostgreSQL 16 container failed to become ready');
}

async function main() {
  console.log('[live-verify] Starting ephemeral PostgreSQL 16 container...');
  execFileSync('docker', [
    'run',
    '-d',
    '--rm',
    '--name',
    PG_CONTAINER,
    '-e',
    'POSTGRES_USER=aidevos',
    '-e',
    'POSTGRES_PASSWORD=aidevos',
    '-e',
    'POSTGRES_DB=aidevos_open',
    '-p',
    `127.0.0.1:${PG_PORT}:5432`,
    'postgres:16',
  ]);

  let adminPool;
  let appPool;
  try {
    await waitForPg(ADMIN_URL);
    adminPool = createDbPool(ADMIN_URL);

    // 1. Apply all three migrations & verify idempotency
    const applied1 = await runMigrations(adminPool);
    assert(
      applied1.length === 3 &&
        applied1[0] === '0001_initial' &&
        applied1[1] === '0002_runtime_hardening' &&
        applied1[2] === '0003_issue_intake',
      `Expected [0001_initial, 0002_runtime_hardening, 0003_issue_intake] applied, got ${applied1}`,
    );
    const applied2 = await runMigrations(adminPool);
    assert(applied2.length === 0, 'Second migration pass must be idempotent no-op');
    console.log('[live-verify] PASS: 0001_initial + 0002_runtime_hardening + 0003_issue_intake applied cleanly & idempotently on Postgres 16');

    // 2. Create non-superuser role without BYPASSRLS to prove true RLS isolation
    await adminPool.query(`
      CREATE ROLE aidevos_app LOGIN PASSWORD 'aidevos_app' NOSUPERUSER NOBYPASSRLS;
      GRANT USAGE ON SCHEMA public TO aidevos_app;
      GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO aidevos_app;
      GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO aidevos_app;
    `);
    appPool = createDbPool(APP_URL);

    const orgA = crypto.randomUUID();
    const orgB = crypto.randomUUID();
    const roleResult = await adminPool.query(
      `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'aidevos_app'`,
    );
    assert(
      roleResult.rows.length === 1 &&
        roleResult.rows[0].rolsuper === false &&
        roleResult.rows[0].rolbypassrls === false,
      'aidevos_app must be a non-superuser NOBYPASSRLS role',
    );
    const repo = new PgOrchestrationRepository(appPool);
    await repo.upsertOrgAndDefaultQuota(orgA, 'org-a');
    await repo.upsertOrgAndDefaultQuota(orgB, 'org-b');

    // Insert projects under Org A and Org B
    const projA = crypto.randomUUID();
    const projB = crypto.randomUUID();
    await withOrgTransaction(appPool, orgA, async (c) => {
      await c.query(
        `INSERT INTO projects (org_id, id, forge_kind, forge_instance, forge_repo_id, default_branch, forge_secret_ref)
         VALUES ($1,$2,'gitlab','gitlab.corp.internal','team-a/service','main','vault://a')`,
        [orgA, projA],
      );
    });
    await withOrgTransaction(appPool, orgB, async (c) => {
      await c.query(
        `INSERT INTO projects (org_id, id, forge_kind, forge_instance, forge_repo_id, default_branch, forge_secret_ref)
         VALUES ($1,$2,'ghe','git.corp.internal','team-b/service','main','vault://b')`,
        [orgB, projB],
      );
    });

    // Cross-org RLS check: Org A must see ONLY projA (1 row), never projB
    const visibleToA = await withOrgTransaction(appPool, orgA, async (c) => {
      const res = await c.query(`SELECT id FROM projects`);
      return res.rows.map((r) => r.id);
    });
    assert(visibleToA.length === 1 && visibleToA[0] === projA, `RLS leak! Org A saw ${visibleToA}`);
    console.log('[live-verify] PASS: PostgreSQL RLS strictly isolates Org A vs Org B under NOBYPASSRLS role');

    // 3. Verify issue_intakes RLS isolation under the NOBYPASSRLS app role
    const issueA = crypto.randomUUID();
    const issueB = crypto.randomUUID();
    await withOrgTransaction(appPool, orgA, async (c) => {
      await c.query(
        `INSERT INTO issue_intakes
           (org_id, id, project_id, source_kind, external_issue_id, issue_number, title, reserved_change_key, phase)
         VALUES ($1,$2,$3,'forge_issue','issue-a','1','Issue A','issue-a','triage_queued')`,
        [orgA, issueA, projA],
      );
    });
    await withOrgTransaction(appPool, orgB, async (c) => {
      await c.query(
        `INSERT INTO issue_intakes
           (org_id, id, project_id, source_kind, external_issue_id, issue_number, title, reserved_change_key, phase)
         VALUES ($1,$2,$3,'forge_issue','issue-b','2','Issue B','issue-b','triage_queued')`,
        [orgB, issueB, projB],
      );
    });
    const visibleIssuesToA = await withOrgTransaction(appPool, orgA, async (c) => {
      const res = await c.query(`SELECT id FROM issue_intakes`);
      return res.rows.map((r) => r.id);
    });
    assert(
      visibleIssuesToA.length === 1 && visibleIssuesToA[0] === issueA,
      `issue_intakes RLS leak! Org A saw ${visibleIssuesToA}`,
    );
    console.log('[live-verify] PASS: issue_intakes RLS isolates Org A vs Org B under NOBYPASSRLS role');

    // 4. Append-only audit trigger check
    await repo.appendAuditEvent({
      orgId: orgA,
      eventType: 'live_test_event',
      actorSubject: 'verifier@corp.internal',
    });
    let mutationRejected = false;
    try {
      await withOrgTransaction(appPool, orgA, async (c) => {
        await c.query(`DELETE FROM audit_events WHERE org_id = $1`, [orgA]);
      });
    } catch (err) {
      mutationRejected = String(err).includes('append-only');
    }
    assert(mutationRejected, 'audit_events DELETE must be rejected by append-only trigger');
    console.log('[live-verify] PASS: Append-only trigger blocks audit_events mutation');

    // 5. Real PgOrchestrationRepository run + FOR UPDATE SKIP LOCKED claim + lease fencing
    const specId = crypto.randomUUID();
    const tplId = crypto.randomUUID();
    const runId = crypto.randomUUID();
    const taskId = crypto.randomUUID();
    await withOrgTransaction(appPool, orgA, async (c) => {
      await c.query(
        `INSERT INTO specs (org_id, project_id, id, change_key, revision, state, source_sha, bundle_sha, bundle_uri)
         VALUES ($1,$2,$3,'001-live',1,'frozen',$4,$5,'file:///tmp/spec.json')`,
        [orgA, projA, specId, '1'.repeat(40), 'a'.repeat(64)],
      );
      await c.query(
        `INSERT INTO workflow_templates (org_id, id, slug, version, definition, definition_sha)
         VALUES ($1,$2,'standard',1,'{}'::jsonb,$3)`,
        [orgA, tplId, 'b'.repeat(64)],
      );
    });

    await repo.createRunWithGraph(
      orgA,
      {
        orgId: orgA,
        id: runId,
        projectId: projA,
        specId,
        templateId: tplId,
        requestKey: 'live-req-1',
        inputSha: 'c'.repeat(64),
        targetRef: 'refs/heads/main',
        baseSha: '1'.repeat(40),
        headSha: null,
        generation: 1,
        state: 'queued',
        policySnapshot: {},
        reworkLeft: 2,
        deadlineAt: new Date(Date.now() + 3_600_000).toISOString(),
        createdAt: new Date().toISOString(),
      },
      [
        {
          orgId: orgA,
          runId,
          id: taskId,
          nodeKey: 'implement',
          generation: 1,
          kind: 'agent',
          state: 'ready',
          input: {},
          failureCode: null,
          availableAt: new Date().toISOString(),
          leaseEpoch: 0,
          leaseOwner: null,
          leaseUntil: null,
          attemptNo: 0,
          maxAttempts: 3,
        },
      ],
      [],
    );

    const claimed = await repo.claimNextTask(orgA, 'live-worker-1', 60);
    assert(claimed && claimed.task.id === taskId && claimed.task.leaseEpoch === 1, 'Claim failed');
    const renewedOk = await repo.renewLeaseFenced({
      orgId: orgA,
      runId,
      taskId,
      generation: 1,
      leaseEpoch: 1,
      leaseOwner: 'live-worker-1',
    });
    assert(renewedOk === true, 'Valid lease renewal must succeed');
    const staleRenew = await repo.renewLeaseFenced({
      orgId: orgA,
      runId,
      taskId,
      generation: 1,
      leaseEpoch: 99,
      leaseOwner: 'live-worker-1',
    });
    assert(staleRenew === false, 'Stale epoch lease renewal must be rejected');
    console.log('[live-verify] PASS: PgOrchestrationRepository claim + fenced lease renewal verified on Postgres 16');

    // 6. Real DockerSandboxProvider hardened container (--network=none, uid=10001, zero secrets, 0 leaks)
    const workerId = `live-verify-${Date.now()}`;
    const docker = new DockerSandboxProvider({ workerId });
    const handle = await docker.start({
      attempt: { orgId: orgA, runId, taskId, generation: 1, leaseEpoch: 1 },
      input: { digest: 'd'.repeat(64), uri: 'file:///tmp/in' },
      toolchain: { imageDigest: 'node:22-alpine', language: 'node' },
      network: 'none',
      limits: { cpuMillis: 1000, memoryMiB: 256, pidsLimit: 64, timeoutSeconds: 30 },
      env: {
        CI: 'true',
        DATABASE_URL: 'postgres://MUST_NOT_LEAK',
        GITHUB_TOKEN: 'ghp_MUST_NOT_LEAK',
      },
      command: [
        'node',
        '-e',
        'const uid = process.getuid(); const leaked = Boolean(process.env.DATABASE_URL || process.env.GITHUB_TOKEN); console.log(JSON.stringify({ uid, ci: process.env.CI, leaked })); if (uid !== 10001 || leaked) process.exit(2);',
      ],
      deadline: new Date(Date.now() + 30_000).toISOString(),
    });
    const res = await docker.observe(handle);
    assert(res.exitCode === 0, `Docker sandbox failed with exitCode=${res.exitCode}: ${res.stdout}`);
    assert(res.stdout.includes('"uid":10001') && res.stdout.includes('"leaked":false'), `Unexpected sandbox output: ${res.stdout}`);

    const remaining = await reapOrphanSandboxes(docker, workerId, new Set());
    assert(remaining.length === 0, `Leaked containers found: ${remaining}`);
    console.log('[live-verify] PASS: Real Docker --network=none sandbox (uid=10001, zero leaked secrets, 0 orphan containers)');
  } finally {
    await appPool?.end().catch(() => undefined);
    await adminPool?.end().catch(() => undefined);
    try {
      execFileSync('docker', ['rm', '-f', PG_CONTAINER], { stdio: 'ignore' });
    } catch {
      // already removed
    }
  }
}

await main();
