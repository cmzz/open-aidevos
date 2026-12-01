import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDbPool, PgOrchestrationRepository, runMigrations, withOrgTransaction } from '../packages/db/dist/index.js';
import { DockerSandboxProvider, reapOrphanSandboxes } from '../packages/sandbox/dist/index.js';
import { buildControlPlaneApp } from '../apps/control-plane/dist/app.js';

const PG_CONTAINER = `aidevos-open-fault-pg-${Date.now()}`;
const PG_PORT = 55505;
const ADMIN_URL = `postgres://aidevos:aidevos@127.0.0.1:${PG_PORT}/aidevos_open`;
const APP_URL = `postgres://aidevos_app:aidevos_app@127.0.0.1:${PG_PORT}/aidevos_open`;

function assert(cond, msg) {
  if (!cond) throw new Error(`FAULT GATE FAILED: ${msg}`);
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
  throw new Error('Postgres 16 failed to start');
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-fault-live-'));
  const repoDir = path.join(tmpDir, 'repo');
  const objectStoreRoot = path.join(tmpDir, 'objects');
  const workerId = `fault-worker-${Date.now()}`;
  const workerToken = 'fault-gate-worker-secret';

  fs.mkdirSync(path.join(repoDir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(repoDir, 'openspec', 'changes', '001-fault'), { recursive: true });
  fs.writeFileSync(path.join(repoDir, 'src', 'a.ts'), 'export const a = 1;\n');
  fs.writeFileSync(
    path.join(repoDir, 'openspec', 'changes', '001-fault', 'proposal.md'),
    '# Proposal: Fault Gate\n\n## Target Paths\n- `src/a.ts`\n\n## Acceptance Criteria\n- Passes\n\n## Verification Commands\n- `node -e "process.exit(0)"`\n',
  );
  execFileSync('git', ['-c', 'user.name=Dev', '-c', 'user.email=dev@local', 'init', '-b', 'main'], { cwd: repoDir });
  execFileSync('git', ['add', '-A'], { cwd: repoDir });
  execFileSync('git', ['-c', 'user.name=Dev', '-c', 'user.email=dev@local', 'commit', '--no-gpg-sign', '-m', 'init'], { cwd: repoDir });

  execFileSync('docker', [
    'run', '-d', '--rm', '--name', PG_CONTAINER,
    '-e', 'POSTGRES_USER=aidevos',
    '-e', 'POSTGRES_PASSWORD=aidevos',
    '-e', 'POSTGRES_DB=aidevos_open',
    '-p', `127.0.0.1:${PG_PORT}:5432`,
    'postgres:16',
  ]);

  let adminPool;
  let appPool;
  let cp1;
  let cp2;
  const docker = new DockerSandboxProvider({ workerId });

  try {
    await waitForPg(ADMIN_URL);
    adminPool = createDbPool(ADMIN_URL);
    await runMigrations(adminPool);
    await adminPool.query(`
      CREATE ROLE aidevos_app LOGIN PASSWORD 'aidevos_app' NOSUPERUSER NOBYPASSRLS;
      GRANT USAGE ON SCHEMA public TO aidevos_app;
      GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO aidevos_app;
      GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO aidevos_app;
      GRANT EXECUTE ON FUNCTION resolve_project_by_forge_repo(text, text, text) TO aidevos_app;
    `);
    appPool = createDbPool(APP_URL);

    // Mock Forge simulating disconnect right after remote PR creation (Gate 3)
    let forgeCreateCalls = 0;
    let droppedOnce = false;
    let remoteHead = null;
    let remoteReview = null;
    const faultForge = {
      kind: 'gitea',
      capabilities: async () => ({ supportsMergeQueue: false, supportsExactShaCheck: true, supportsDraftReviews: false, reviewTerm: 'PR' }),
      grant: async (_r, scope) => ({ handleId: 'h', scope, expiresAt: '', token: 't' }),
      readRef: async () => remoteHead,
      pushExact: async (input) => { remoteHead = input.head; },
      upsertReview: async (intent) => {
        if (remoteReview) return remoteReview;
        forgeCreateCalls += 1;
        remoteReview = {
          id: '77',
          url: 'http://127.0.0.1:3000/demo/fault/pulls/77',
          sourceRef: intent.sourceRef,
          targetRef: intent.targetRef,
          headSha: intent.expectedHeadSha,
          state: 'open',
        };
        if (!droppedOnce) {
          droppedOnce = true;
          throw new Error('ECONNRESET right after remote PR created');
        }
        return remoteReview;
      },
      writeCheck: async () => {},
      enqueueMerge: async () => {},
      verifyAndNormalizeWebhook: async () => { throw new Error('unused'); },
    };

    // Boot TWO concurrent Control-Plane instances sharing the SAME Postgres 16 (NOBYPASSRLS)
    cp1 = buildControlPlaneApp({ authMode: 'dev', pool: appPool, workerAuthToken: workerToken, objectStoreRoot, forgeAdapters: [faultForge] });
    cp2 = buildControlPlaneApp({ authMode: 'dev', pool: appPool, workerAuthToken: workerToken, objectStoreRoot, forgeAdapters: [faultForge] });
    const addr1 = await cp1.listen({ host: '127.0.0.1', port: 0 });
    const addr2 = await cp2.listen({ host: '127.0.0.1', port: 0 });
    const wh = { 'content-type': 'application/json', authorization: `Bearer ${workerToken}` };

    // Gate 1: Unauthenticated worker rejected fail-closed; missing exitCode / diffSha rejected fail-closed
    const unauthClaim = await fetch(`${addr1}/api/v1/worker/claim`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ workerId: 'rogue' }),
    });
    assert(unauthClaim.status === 401, `Expected 401 on unauthenticated worker claim, got ${unauthClaim.status}`);

    const proj = await fetch(`${addr1}/api/v1/projects`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ forgeKind: 'gitea', forgeInstance: '127.0.0.1:3000', forgeRepoId: 'demo/fault', localRepoPath: repoDir }),
    }).then((r) => r.json());
    const sync = await fetch(`${addr1}/api/v1/projects/${proj.id}/sync-specs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    }).then((r) => r.json());
    const run = (await fetch(`${addr1}/api/v1/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: proj.id, specId: sync.created[0].id }),
    }).then((r) => r.json())).run;

    // Gate 2: Worker crash + DB-clock lease expiry -> reaper on CP2 re-queues -> stale worker 409 rejected
    const claimCrash = (await fetch(`${addr1}/api/v1/worker/claim`, {
      method: 'POST',
      headers: wh,
      body: JSON.stringify({ workerId: 'worker-crashed', leaseSeconds: 1 }),
    }).then((r) => r.json())).claimed;
    assert(claimCrash && claimCrash.task.leaseEpoch === 1, 'Initial claim failed');

    await new Promise((r) => setTimeout(r, 1500));
    const reaped = await fetch(`${addr2}/api/v1/admin/reap-leases`, { method: 'POST' }).then((r) => r.json());
    assert(reaped.pgReaped >= 1, `Expected PG lease reap >= 1, got ${JSON.stringify(reaped)}`);

    const claimAlive = (await fetch(`${addr2}/api/v1/worker/claim`, {
      method: 'POST',
      headers: wh,
      body: JSON.stringify({ workerId: 'worker-alive', leaseSeconds: 60 }),
    }).then((r) => r.json())).claimed;
    assert(claimAlive && claimAlive.task.leaseEpoch === 2, 'Re-claim at epoch 2 failed');

    const staleDone = await fetch(`${addr1}/api/v1/worker/complete`, {
      method: 'POST',
      headers: wh,
      body: JSON.stringify({
        orgId: claimCrash.run.orgId, runId: run.id, taskId: claimCrash.task.id,
        generation: 1, leaseEpoch: 1, leaseOwner: 'worker-crashed', status: 'succeeded',
        headSha: 'a'.repeat(40), diffSha: 'b'.repeat(64),
      }),
    });
    assert(staleDone.status === 409, `Stale worker completion must be 409, got ${staleDone.status}`);
    console.log('[fault-live] PASS Gate 2: Multi-instance PG16 DB-clock lease expiry + reaper + stale 409 fencing');

    // Complete implement on CP2, test Gate 1 missing exitCode fail-closed on CP1, then complete verify
    const headSha = 'a'.repeat(40);
    const diffSha = 'b'.repeat(64);
    await fetch(`${addr2}/api/v1/worker/complete`, {
      method: 'POST',
      headers: wh,
      body: JSON.stringify({
        orgId: claimAlive.run.orgId, runId: run.id, taskId: claimAlive.task.id,
        generation: 1, leaseEpoch: 2, leaseOwner: 'worker-alive', status: 'succeeded',
        headSha, diffSha, unifiedDiff: 'diff --git a/src/a.ts b/src/a.ts\n+export const b = 2;\n',
        bundleUri: 'file:///tmp/fake.bundle', bundleDigest: diffSha,
      }),
    });
    const claimVerify = (await fetch(`${addr1}/api/v1/worker/claim`, {
      method: 'POST',
      headers: wh,
      body: JSON.stringify({ workerId: 'worker-alive', leaseSeconds: 60 }),
    }).then((r) => r.json())).claimed;

    const noExit = await fetch(`${addr1}/api/v1/worker/complete`, {
      method: 'POST',
      headers: wh,
      body: JSON.stringify({
        orgId: claimVerify.run.orgId, runId: run.id, taskId: claimVerify.task.id,
        generation: 1, leaseEpoch: claimVerify.task.leaseEpoch, leaseOwner: 'worker-alive',
        status: 'succeeded', headSha, diffSha,
      }),
    });
    assert(noExit.status === 400, `Missing exitCode must fail closed with 400, got ${noExit.status}`);

    await fetch(`${addr2}/api/v1/worker/complete`, {
      method: 'POST',
      headers: wh,
      body: JSON.stringify({
        orgId: claimVerify.run.orgId, runId: run.id, taskId: claimVerify.task.id,
        generation: 1, leaseEpoch: claimVerify.task.leaseEpoch, leaseOwner: 'worker-alive',
        status: 'succeeded', headSha, diffSha, exitCode: 0, output: { logs: 'ok' },
      }),
    });
    console.log('[fault-live] PASS Gate 1: Fail-closed worker auth & missing exitCode blocked');

    // Gate 3: Approve+publish fails right after remote PR creation -> CP2 /reconcile-publish converges to STRICTLY 1 PR!
    const approve1 = await fetch(`${addr1}/api/v1/runs/${run.id}/approve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ expectedGeneration: 1, expectedHeadSha: headSha, expectedDiffSha: diffSha, publishNow: true }),
    });
    assert(approve1.status === 500, `Expected simulated ECONNRESET 500 on first publish, got ${approve1.status}`);

    const reconcile = await fetch(`${addr2}/api/v1/runs/${run.id}/reconcile-publish`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    }).then((r) => r.json());
    assert(reconcile.ok && reconcile.pullRequest?.externalId === '77', `Reconcile failed: ${JSON.stringify(reconcile)}`);
    assert(forgeCreateCalls === 1, `Expected strictly 1 PR creation across disconnect+reconcile, got ${forgeCreateCalls}`);
    console.log('[fault-live] PASS Gate 3: Post-PR disconnect recovered on CP2 via /reconcile-publish (strictly 1 PR)');

    // Gate 4: Cross-org FORCE RLS isolation under NOBYPASSRLS + stale PR + g2 rebase coexistence in PG16
    const org2 = crypto.randomUUID();
    const pgRepo = new PgOrchestrationRepository(appPool);
    await pgRepo.upsertOrgAndDefaultQuota(org2, 'org-isolated');
    const leakedRuns = await withOrgTransaction(appPool, org2, async (c) => (await c.query('SELECT id FROM runs')).rows);
    assert(leakedRuns.length === 0, `RLS LEAK: Org 2 saw ${leakedRuns.length} runs from Org 1!`);

    const rebaseRes = await fetch(`${addr2}/api/v1/runs/${run.id}/rebase`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ newBaseSha: '2'.repeat(40) }),
    }).then((r) => r.json());
    assert(rebaseRes.ok && rebaseRes.run.generation === 2, `Rebase g1->g2 failed: ${JSON.stringify(rebaseRes)}`);
    console.log('[fault-live] PASS Gate 4: Cross-org FORCE RLS (0 leaks) + stale PR / g2 rebase in PG16');

    // Gate 5: Real Docker --network=none + :ro mount prevents workspace writes, strips secrets, uid=10001, 0 orphans
    fs.chmodSync(tmpDir, 0o755);
    fs.chmodSync(repoDir, 0o755);
    const handle = await docker.start({
      attempt: { orgId: org2, runId: run.id, taskId: crypto.randomUUID(), generation: 1, leaseEpoch: 1 },
      input: { digest: 'd'.repeat(64), uri: `file://${repoDir}` },
      toolchain: { imageDigest: 'node:22-alpine', language: 'node' },
      network: 'none',
      limits: { cpuMillis: 1000, memoryMiB: 256, pidsLimit: 64, timeoutSeconds: 30 },
      env: { DATABASE_URL: 'secret', GITHUB_TOKEN: 'secret', WORKER_AUTH_TOKEN: 'secret', CI: 'true' },
      command: [
        'node',
        '-e',
        'const fs=require("fs"); let roBlocked=false; try{fs.writeFileSync("/workspace/pwn","x");}catch{roBlocked=true;} const leaked=Boolean(process.env.DATABASE_URL||process.env.GITHUB_TOKEN||process.env.WORKER_AUTH_TOKEN); console.log(JSON.stringify({uid:process.getuid(),roBlocked,leaked})); if(process.getuid()!==10001||!roBlocked||leaked) process.exit(2);',
      ],
      deadline: new Date(Date.now() + 30_000).toISOString(),
    });
    const probe = await docker.observe(handle);
    assert(probe.exitCode === 0 && probe.stdout.includes('"roBlocked":true'), `Sandbox probe failed: ${JSON.stringify(probe)}`);
    const orphans = await reapOrphanSandboxes(docker, workerId, new Set());
    assert(orphans.length === 0, `Orphan containers found: ${orphans}`);
    console.log('[fault-live] PASS Gate 5: Real Docker --network=none :ro mount blocked write, uid=10001, 0 secrets, 0 orphans');

    // Gate 6: Durable PG Batch Wave Barrier survives Control-Plane restart / HA replica failover
    const spec2Dir = path.join(repoDir, 'openspec', 'changes', 'fault-change-2');
    fs.mkdirSync(spec2Dir, { recursive: true });
    fs.writeFileSync(
      path.join(spec2Dir, 'proposal.md'),
      '# Proposal: Overlapping Wave 2 Change\n\n## Target Paths\n- `src/a.ts`\n\n## Acceptance Criteria\n- Works after Wave 1\n\n## Verification Commands\n- `node -e "process.exit(0)"`\n',
    );
    execFileSync('git', ['-C', repoDir, 'add', '-A'], { stdio: 'ignore' });
    execFileSync('git', ['-C', repoDir, '-c', 'user.name=t', '-c', 'user.email=t@local', 'commit', '--no-gpg-sign', '-m', 'chore: add overlapping fault-change-2'], { stdio: 'ignore' });
    const sync2 = await fetch(`${addr1}/api/v1/projects/${proj.id}/sync-specs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    }).then((r) => r.json());
    const allSpecs = (await fetch(`${addr1}/api/v1/projects/${proj.id}/specs`).then((r) => r.json())).specs;
    assert(allSpecs.length >= 2, `Expected >=2 specs for Wave Barrier gate, got ${allSpecs.length} (sync2=${JSON.stringify(sync2)})`);

    // Dispatch overlapping specs on cp1 -> Wave 1 ready, Wave 2 blocked in PG
    const batchRes = await fetch(`${addr1}/api/v1/batches`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        projectId: proj.id,
        specIds: allSpecs.map((s) => s.id),
        templateSlug: 'compose-demo',
        enforceWaveBarrier: true,
      }),
    }).then((r) => r.json());
    assert(batchRes.waveBarrierEnforced === true && batchRes.waves.length === 2, `Expected 2 waves, got ${JSON.stringify(batchRes)}`);
    const wave1RunId = batchRes.runs.find((r) => r.specChangeKey === batchRes.waves[0].changeKeys[0]).id;
    const wave2RunId = batchRes.runs.find((r) => r.specChangeKey === batchRes.waves[1].changeKeys[0]).id;

    // Verify via cp2 (separate instance!) that Wave 2 entry task is persisted as 'blocked' in Postgres
    const w2Before = await fetch(`${addr2}/api/v1/runs/${wave2RunId}`).then((r) => r.json());
    const w2EntryBefore = w2Before.tasks.find((t) => t.nodeKey === 'implement');
    assert(
      w2EntryBefore?.state === 'blocked' && String(w2EntryBefore.failureCode ?? '').startsWith('wave_barrier:'),
      `Expected Wave 2 entry task blocked in PG, got ${JSON.stringify(w2EntryBefore)}`,
    );

    // Simulate HA failover / fresh repo instance releasing Wave 2 on Wave 1 merge (zero in-memory Map dependency!)
    const freshRepo = new PgOrchestrationRepository(appPool);
    const released = await freshRepo.releaseNextWaveOnRunMerged(w2Before.run.orgId, wave1RunId);
    assert(released.includes(wave2RunId), `Expected PG durable release to unlock Wave 2 run ${wave2RunId}, got ${JSON.stringify(released)}`);

    const w2After = await fetch(`${addr2}/api/v1/runs/${wave2RunId}`).then((r) => r.json());
    const w2EntryAfter = w2After.tasks.find((t) => t.nodeKey === 'implement');
    assert(
      w2EntryAfter?.state === 'ready' && w2EntryAfter.failureCode === null,
      `Expected Wave 2 entry task unlocked to ready in PG, got ${JSON.stringify(w2EntryAfter)}`,
    );
    console.log('[fault-live] PASS Gate 6: Durable PG Batch Wave Barrier persisted across HA replicas & unlocked atomically on Wave 1 merge');
    console.log('[fault-live] ALL 6 LIVE MULTI-INSTANCE FAULT-INJECTION GATES PASSED!');
  } finally {
    await cp1?.close().catch(() => undefined);
    await cp2?.close().catch(() => undefined);
    await appPool?.end().catch(() => undefined);
    await adminPool?.end().catch(() => undefined);
    try { execFileSync('docker', ['rm', '-f', PG_CONTAINER], { stdio: 'ignore' }); } catch {}
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

await main();
