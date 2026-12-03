import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDbPool, runMigrations } from '../packages/db/dist/index.js';
import { pushCandidateBundleExact } from '../packages/forge/dist/index.js';
import { DockerSandboxProvider, reapOrphanSandboxes } from '../packages/sandbox/dist/index.js';
import { buildControlPlaneApp } from '../apps/control-plane/dist/app.js';
import { runWorkerOnce } from '../apps/worker/dist/index.js';

const PG_CONTAINER = `aidevos-open-e2e-pg-${Date.now()}`;
const PG_PORT = 55501;
const PG_URL = `postgres://aidevos:aidevos@127.0.0.1:${PG_PORT}/aidevos_open`;

function assert(cond, msg) {
  if (!cond) throw new Error(`LIVE E2E ASSERTION FAILED: ${msg}`);
}

function runGit(cwd, args) {
  return execFileSync(
    'git',
    ['-c', 'core.hooksPath=/dev/null', '-c', 'user.name=Dev', '-c', 'user.email=dev@corp.internal', ...args],
    { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  ).trim();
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
  throw new Error('PostgreSQL 16 failed to start');
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-live-e2e-'));
  const bareRemote = path.join(tmpDir, 'remote.git');
  const sourceRepo = path.join(tmpDir, 'source-repo');
  const objectStoreRoot = path.join(tmpDir, 'objects');
  const workerId = `live-e2e-worker-${Date.now()}`;

  console.log('[e2e-live] 1. Starting ephemeral PostgreSQL 16...');
  execFileSync('docker', [
    'run', '-d', '--rm', '--name', PG_CONTAINER,
    '-e', 'POSTGRES_USER=aidevos',
    '-e', 'POSTGRES_PASSWORD=aidevos',
    '-e', 'POSTGRES_DB=aidevos_open',
    '-p', `127.0.0.1:${PG_PORT}:5432`,
    'postgres:16',
  ]);

  let pool;
  let app;
  const dockerProvider = new DockerSandboxProvider({ workerId });

  try {
    await waitForPg(PG_URL);
    pool = createDbPool(PG_URL);
    await runMigrations(pool);
    console.log('[e2e-live] 2. Migrated 13-table schema on live PostgreSQL 16.');

    // Create real bare remote repository + real source working repo with OpenSpec + tests
    fs.mkdirSync(bareRemote, { recursive: true });
    execFileSync('git', ['init', '--bare', bareRemote]);
    fs.mkdirSync(path.join(sourceRepo, 'src'), { recursive: true });
    fs.mkdirSync(path.join(sourceRepo, 'tests'), { recursive: true });
    fs.mkdirSync(path.join(sourceRepo, 'openspec', 'changes', '001-health-meta'), { recursive: true });

    fs.writeFileSync(
      path.join(sourceRepo, 'src', 'health.mjs'),
      'export function getHealth() { return { status: "ok" }; }\n',
    );
    fs.writeFileSync(
      path.join(sourceRepo, 'tests', 'health.test.mjs'),
      `import test from 'node:test';
import assert from 'node:assert/strict';
import { getHealth } from '../src/health.mjs';
test('health returns ok', () => {
  assert.equal(getHealth().status, 'ok');
});
`,
    );
    fs.writeFileSync(
      path.join(sourceRepo, 'openspec', 'changes', '001-health-meta', 'proposal.md'),
      `# Proposal: Add Version Metadata to Health Endpoint

## Target Paths
- \`src/health.mjs\`
- \`tests/health.test.mjs\`

## Acceptance Criteria
- \`getHealth()\` returns \`{ status: "ok", version: "1.0.0" }\`.
- Offline \`node --test tests/health.test.mjs\` exits 0.

## Verification Commands
- \`node --test tests/health.test.mjs\`
`,
    );

    runGit(sourceRepo, ['init', '-b', 'main']);
    runGit(sourceRepo, ['add', '-A']);
    runGit(sourceRepo, ['commit', '--no-gpg-sign', '-m', 'init repo with OpenSpec']);
    runGit(sourceRepo, ['remote', 'add', 'origin', bareRemote]);
    runGit(sourceRepo, ['push', '-u', 'origin', 'main']);
    const baseSha = runGit(sourceRepo, ['rev-parse', 'HEAD']);

    // Real bare-repo Forge adapter: performs ACTUAL git push from bundle into bareRemote and reads back remote SHA
    const publishedChecks = [];
    const bareForgeAdapter = {
      kind: 'gitea',
      async capabilities() {
        return { supportsMergeQueue: false, supportsExactShaCheck: true, supportsDraftReviews: false, reviewTerm: 'PR' };
      },
      async grant(_repo, scope) {
        return { handleId: 'live-h1', scope, expiresAt: new Date(Date.now() + 60_000).toISOString(), token: '' };
      },
      async readRef(_repo, ref) {
        try {
          return execFileSync('git', ['-C', bareRemote, 'rev-parse', '--verify', ref], {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore'],
          }).trim();
        } catch {
          return null;
        }
      },
      async pushExact(input) {
        const current = await this.readRef(input.repo, input.ref);
        assert(current === input.expected || current === input.head, 'exact-ref mismatch');
        if (current === input.head) return;
        pushCandidateBundleExact({
          bundleUri: input.candidate.uri,
          remoteUrl: bareRemote,
          remoteRef: input.ref,
          expectedRemoteSha: current,
          expectedHeadSha: input.head,
        });
      },
      async upsertReview(intent) {
        const remoteHead = await this.readRef(intent.repo, intent.sourceRef);
        assert(remoteHead === intent.expectedHeadSha, `Bare remote ref head ${remoteHead} !== expected ${intent.expectedHeadSha}`);
        return {
          id: '1',
          url: `http://127.0.0.1:3000/${intent.repo.id}/pulls/1`,
          sourceRef: intent.sourceRef,
          targetRef: intent.targetRef,
          headSha: remoteHead,
          state: 'open',
        };
      },
      async writeCheck(check) {
        publishedChecks.push(check);
      },
      async enqueueMerge() {},
      async verifyAndNormalizeWebhook() {
        throw new Error('unused');
      },
    };

    // 3. Start real Control Plane backed by REAL PostgreSQL 16
    app = buildControlPlaneApp({
      authMode: 'dev',
      pool,
      objectStoreRoot,
      forgeAdapters: [bareForgeAdapter],
    });
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    console.log(`[e2e-live] 3. Control Plane listening at ${address} (persistence=postgres)`);

    const health = await fetch(`${address}/healthz`).then((r) => r.json());
    assert(health.persistence === 'postgres', `Expected postgres persistence, got ${health.persistence}`);

    // 4. Register project & sync repo-native OpenSpec into real Postgres
    const proj = await fetch(`${address}/api/v1/projects`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        forgeKind: 'gitea',
        forgeInstance: '127.0.0.1:3000',
        forgeRepoId: 'demo/health-service',
        localRepoPath: sourceRepo,
      }),
    }).then((r) => r.json());

    const sync = await fetch(`${address}/api/v1/projects/${proj.id}/sync-specs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    }).then((r) => r.json());
    assert(sync.sourceSha === baseSha && sync.created.length === 1, 'Spec sync failed');

    const pgSpecRows = await pool.query('SELECT change_key, revision, state, source_sha FROM specs');
    assert(pgSpecRows.rows.length === 1 && pgSpecRows.rows[0].change_key === '001-health-meta', 'Spec not persisted in Postgres 16!');
    console.log('[e2e-live] 4. Repo-native OpenSpec persisted in real PostgreSQL 16.');

    // Register node --test verification template & dispatch batch
    await fetch(`${address}/api/v1/templates`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        slug: 'node-offline-verify',
        version: 1,
        name: 'Node Offline Verify',
        nodes: [
          { key: 'implement', kind: 'agent', backend: 'demo' },
          {
            key: 'verify',
            kind: 'script',
            network: 'none',
            commands: ['node --test tests/health.test.mjs'],
            immutablePaths: ['.github/workflows/**'],
          },
          { key: 'review_gate', kind: 'human_gate' },
          { key: 'publish', kind: 'system', action: 'publish_pr' },
        ],
        edges: [
          { from: 'implement', to: 'verify', kind: 'success', maxLoops: 0 },
          { from: 'verify', to: 'implement', kind: 'failure_loop', maxLoops: 2 },
          { from: 'verify', to: 'review_gate', kind: 'success', maxLoops: 0 },
          { from: 'review_gate', to: 'publish', kind: 'success', maxLoops: 0 },
        ],
      }),
    });

    const batch = await fetch(`${address}/api/v1/batches`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        projectId: proj.id,
        specIds: [sync.created[0].id],
        templateSlug: 'node-offline-verify',
      }),
    }).then((r) => r.json());
    assert(batch.dispatchedCount === 1 && batch.waves.length === 1, 'Batch dispatch failed');
    const runId = batch.runs[0].id;

    const workerConfig = {
      workerId,
      controlPlaneUrl: address,
      objectStoreRoot,
      sandboxImage: 'node:22-alpine',
      concurrency: 1,
      leaseSeconds: 60,
      heartbeatSeconds: 15,
      pollIntervalMs: 500,
    };

    // 5. Worker executes 'implement' -> produces real Git commit & clean git bundle
    const step1 = await runWorkerOnce({
      config: workerConfig,
      sandboxProvider: dockerProvider,
      agentHandler: async ({ workdir }) => {
        fs.writeFileSync(
          path.join(workdir, 'src', 'health.mjs'),
          'export function getHealth() { return { status: "ok", version: "1.0.0" }; }\n',
        );
        fs.writeFileSync(
          path.join(workdir, 'tests', 'health.test.mjs'),
          `import test from 'node:test';
import assert from 'node:assert/strict';
import { getHealth } from '../src/health.mjs';
test('health returns ok and version 1.0.0', () => {
  assert.deepEqual(getHealth(), { status: 'ok', version: '1.0.0' });
});
`,
        );
      },
    });
    assert(step1.processed && step1.nodeKey === 'implement' && step1.status === 'succeeded', 'Implement step failed');
    console.log('[e2e-live] 5. Worker implemented OpenSpec and exported clean git bundle.');

    // 5.5 Prove full PostgreSQL Control-Plane restart durability (010):
    // Close control-plane #1 mid-run and boot a brand-new control-plane #2 against the same PG16 DB!
    await app.close();
    app = buildControlPlaneApp({
      authMode: 'dev',
      pool,
      objectStoreRoot,
      forgeAdapters: [bareForgeAdapter],
    });
    const address2 = await app.listen({ host: '127.0.0.1', port: 0 });
    workerConfig.controlPlaneUrl = address2;
    console.log(`[e2e-live] 5.5 Control Plane RESTARTED at ${address2}; verifying state recovery from PostgreSQL 16...`);

    // 6. Worker executes 'verify' against restarted Control Plane #2 -> unpacks bundle, checks diff policy, runs REAL Docker --network=none (:ro) node --test!
    const step2 = await runWorkerOnce({
      config: workerConfig,
      sandboxProvider: dockerProvider,
    });
    if (!(step2.processed && step2.nodeKey === 'verify' && step2.status === 'succeeded')) {
      const diag = await fetch(`${address2}/api/v1/runs/${runId}`).then((r) => r.json());
      throw new Error(`Offline Docker verify step failed: ${JSON.stringify({ step2, tasks: diag.tasks })}`);
    }
    console.log('[e2e-live] 6. Worker ran REAL Docker --network=none (:ro) verification after Control Plane restart!');

    // 7. Inspect Evidence Cockpit API & Approve + Publish PR #1 on restarted Control Plane #2
    const evidence = await fetch(`${address2}/api/v1/runs/${runId}/evidence`).then((r) => r.json());
    assert(evidence.run.state === 'awaiting_review', `Expected awaiting_review, got ${evidence.run.state}`);
    assert(evidence.parsedDiff.length === 2, `Expected 2 diff files, got ${evidence.parsedDiff.length}`);
    const attestedHeadSha = evidence.run.headSha;
    const attestedDiffSha = evidence.run.diffSha;

    const approved = await fetch(`${address2}/api/v1/runs/${runId}/approve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-actor-subject': 'lead@corp.internal' },
      body: JSON.stringify({
        expectedGeneration: 1,
        expectedHeadSha: attestedHeadSha,
        expectedDiffSha: attestedDiffSha,
        publishNow: true,
      }),
    }).then((r) => r.json());

    assert(approved.ok === true, `Approval failed: ${JSON.stringify(approved)}`);
    assert(approved.pullRequest?.externalId === '1', `Expected PR #1, got ${JSON.stringify(approved.pullRequest)}`);
    assert(approved.pullRequest?.headSha === attestedHeadSha, 'Published PR headSha mismatch');
    assert(publishedChecks.length === 1 && publishedChecks[0].headSha === attestedHeadSha, 'Exact-SHA check missing');

    // Verify ACTUAL commit exists inside bareRemote at the exact candidate branch ref!
    const remoteRefSha = execFileSync(
      'git',
      ['-C', bareRemote, 'rev-parse', approved.pullRequest.sourceRef],
      { encoding: 'utf8' },
    ).trim();
    assert(remoteRefSha === attestedHeadSha, `Bare remote SHA ${remoteRefSha} !== ${attestedHeadSha}`);

    const finalRun = await fetch(`${address2}/api/v1/runs/${runId}`).then((r) => r.json());
    assert(finalRun.run.state === 'published', `Expected run state published, got ${finalRun.run.state}`);

    const leaked = await reapOrphanSandboxes(dockerProvider, workerId, new Set());
    assert(leaked.length === 0, `Leaked containers: ${leaked}`);

    console.log(
      `[e2e-live] PASS: REAL PR #1 published (${approved.pullRequest.url}) | remote SHA === attested SHA (${attestedHeadSha.slice(0, 12)}) | 0 leaked containers!`,
    );
  } finally {
    await app?.close().catch(() => undefined);
    await pool?.end().catch(() => undefined);
    try {
      execFileSync('docker', ['rm', '-f', PG_CONTAINER], { stdio: 'ignore' });
    } catch {
      // already removed
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

await main();
