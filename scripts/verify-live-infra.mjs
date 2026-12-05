import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDbPool, PgOrchestrationRepository, runMigrations, withOrgTransaction } from '../packages/db/dist/index.js';
import { DockerSandboxProvider, reapOrphanSandboxes } from '../packages/sandbox/dist/index.js';

const PG_CONTAINER = `aidevos-open-live-pg-${Date.now()}`;
const PG_PORT = 55499;
const ADMIN_URL = `postgres://aidevos:aidevos@127.0.0.1:${PG_PORT}/aidevos_open`;
const APP_URL = `postgres://aidevos_app:aidevos_app@127.0.0.1:${PG_PORT}/aidevos_open`;
const MIGRATIONS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../packages/db/migrations');
const expectedMigrations = fs.readdirSync(MIGRATIONS_DIR)
  .filter((file) => file.endsWith('.sql'))
  .sort()
  .map((file) => file.replace(/\.sql$/, ''));
const requiredMigrations = [
  '0001_initial',
  '0002_runtime_hardening',
  '0003_issue_intake',
  '0004_accounts_and_settings',
  '0005_review_comments',
  '0006_product_topology',
  '0007_requirement_delivery',
  '0008_delivery_plans',
];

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

    // 1. Create the restricted app role first so migration 0005 proves its
    // upgrade grants are sufficient without any manual table grants.
    await adminPool.query(`
      CREATE ROLE aidevos_app LOGIN PASSWORD 'aidevos_app' NOSUPERUSER NOBYPASSRLS;
    `);

    // 2. Apply all discovered migrations & verify idempotency.
    assert(
      requiredMigrations.every((version) => expectedMigrations.includes(version)),
      `Migration discovery must include ${requiredMigrations.join(', ')}`,
    );
    const applied1 = await runMigrations(adminPool);
    assert(
      applied1.length === expectedMigrations.length &&
        applied1.every((version, index) => version === expectedMigrations[index]),
      `Expected discovered migrations ${expectedMigrations}, got ${applied1}`,
    );
    const applied2 = await runMigrations(adminPool);
    assert(applied2.length === 0, 'Second migration pass must be idempotent no-op');
    console.log('[live-verify] PASS: All discovered migrations and app-role grants applied cleanly & idempotently');

    // 3. Use the non-superuser role without BYPASSRLS to prove true RLS isolation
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

    // 4. Verify product topology RLS isolation under the NOBYPASSRLS app role.
    const productA = crypto.randomUUID();
    const productB = crypto.randomUUID();
    await withOrgTransaction(appPool, orgA, async (c) => {
      await c.query(
        `INSERT INTO products (org_id, id, slug, name)
         VALUES ($1,$2,'product-a','Product A')`,
        [orgA, productA],
      );
    });
    await withOrgTransaction(appPool, orgB, async (c) => {
      await c.query(
        `INSERT INTO products (org_id, id, slug, name)
         VALUES ($1,$2,'product-b','Product B')`,
        [orgB, productB],
      );
    });
    const visibleProductsToA = await withOrgTransaction(appPool, orgA, async (c) => {
      const res = await c.query(`SELECT id FROM products`);
      return res.rows.map((row) => row.id);
    });
    const visibleProductsToB = await withOrgTransaction(appPool, orgB, async (c) => {
      const res = await c.query(`SELECT id FROM products`);
      return res.rows.map((row) => row.id);
    });
    assert(
      visibleProductsToA.length === 1 && visibleProductsToA[0] === productA,
      `Product RLS leak! Org A saw ${visibleProductsToA}`,
    );
    assert(
      visibleProductsToB.length === 1 && visibleProductsToB[0] === productB,
      `Product RLS leak! Org B saw ${visibleProductsToB}`,
    );
    console.log('[live-verify] PASS: Product topology RLS strictly isolates Org A vs Org B under NOBYPASSRLS role');

    // 5. Verify issue_intakes RLS isolation under the NOBYPASSRLS app role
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

    // 6. Human review comments use forced org RLS and app-role upgrade grants
    const reviewMeta = await adminPool.query(
      `SELECT relrowsecurity, relforcerowsecurity
       FROM pg_class
       WHERE oid = 'public.review_comments'::regclass`,
    );
    assert(
      reviewMeta.rows.length === 1 &&
        reviewMeta.rows[0].relrowsecurity === true &&
        reviewMeta.rows[0].relforcerowsecurity === true,
      'review_comments must enable and force row-level security',
    );
    const reviewA = crypto.randomUUID();
    const reviewB = crypto.randomUUID();
    const reviewRunId = crypto.randomUUID();
    await withOrgTransaction(appPool, orgA, async (c) => {
      await c.query(
        `INSERT INTO review_comments
           (org_id, id, run_id, generation, file_path, line_number, body, author_subject)
         VALUES ($1, $2, $3, 1, 'src/a.ts', 12, 'Org A review', 'reviewer-a')`,
        [orgA, reviewA, reviewRunId],
      );
    });
    await withOrgTransaction(appPool, orgB, async (c) => {
      await c.query(
        `INSERT INTO review_comments
           (org_id, id, run_id, generation, file_path, line_number, body, author_subject)
         VALUES ($1, $2, $3, 1, 'src/b.ts', 21, 'Org B review', 'reviewer-b')`,
        [orgB, reviewB, reviewRunId],
      );
    });
    const visibleReviewsToA = await withOrgTransaction(appPool, orgA, async (c) => {
      const res = await c.query(`SELECT id FROM review_comments`);
      return res.rows.map((row) => row.id);
    });
    assert(
      visibleReviewsToA.length === 1 && visibleReviewsToA[0] === reviewA,
      `review_comments RLS leak! Org A saw ${visibleReviewsToA}`,
    );
    console.log('[live-verify] PASS: review_comments FORCE RLS and aidevos_app grants verified');

    // 7. Account and PAT tables must enforce the same strict organization boundary
    const userA = crypto.randomUUID();
    const userB = crypto.randomUUID();
    await adminPool.query(
      `INSERT INTO users (id, email, display_name)
       VALUES ($1, 'owner-a@example.test', 'Owner A'), ($2, 'owner-b@example.test', 'Owner B')`,
      [userA, userB],
    );
    await withOrgTransaction(appPool, orgA, async (c) => {
      await c.query(
        `INSERT INTO org_memberships (org_id, user_id, role) VALUES ($1, $2, 'owner')`,
        [orgA, userA],
      );
      await c.query(
        `INSERT INTO api_tokens (org_id, id, user_id, name, token_hash, role)
         VALUES ($1, $2, $3, 'token-a', $4, 'maintainer')`,
        [orgA, crypto.randomUUID(), userA, 'a'.repeat(64)],
      );
    });
    await withOrgTransaction(appPool, orgB, async (c) => {
      await c.query(
        `INSERT INTO org_memberships (org_id, user_id, role) VALUES ($1, $2, 'owner')`,
        [orgB, userB],
      );
      await c.query(
        `INSERT INTO api_tokens (org_id, id, user_id, name, token_hash, role)
         VALUES ($1, $2, $3, 'token-b', $4, 'maintainer')`,
        [orgB, crypto.randomUUID(), userB, 'b'.repeat(64)],
      );
    });
    const visibleMembersToA = await withOrgTransaction(appPool, orgA, async (c) => {
      const res = await c.query(`SELECT user_id FROM org_memberships`);
      return res.rows.map((row) => row.user_id);
    });
    assert(
      visibleMembersToA.length === 1 && visibleMembersToA[0] === userA,
      `org_memberships RLS leak! Org A saw ${visibleMembersToA}`,
    );
    const visibleTokensToA = await withOrgTransaction(appPool, orgA, async (c) => {
      const res = await c.query(`SELECT name FROM api_tokens`);
      return res.rows.map((row) => row.name);
    });
    assert(
      visibleTokensToA.length === 1 && visibleTokensToA[0] === 'token-a',
      `api_tokens RLS leak! Org A saw ${visibleTokensToA}`,
    );
    console.log('[live-verify] PASS: org_memberships and api_tokens RLS isolate organizations under NOBYPASSRLS role');

    // 8. Append-only audit trigger check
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

    // 9. Real PgOrchestrationRepository run + FOR UPDATE SKIP LOCKED claim + lease fencing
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

    // 10. Real DockerSandboxProvider hardened container (--network=none, uid=10001, zero secrets, 0 leaks)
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
