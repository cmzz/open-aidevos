import { execFileSync } from 'node:child_process';

const PG_PORT = process.env.POSTGRES_HOST_PORT ?? '15432';
const GITEA_PORT = process.env.GITEA_HOST_PORT ?? '13000';
const CP_PORT = process.env.CONTROL_PLANE_HOST_PORT ?? '14100';
const CP_URL = `http://127.0.0.1:${CP_PORT}`;
const GITEA_URL = `http://127.0.0.1:${GITEA_PORT}`;
const composeEnv = {
  ...process.env,
  POSTGRES_HOST_PORT: PG_PORT,
  GITEA_HOST_PORT: GITEA_PORT,
  CONTROL_PLANE_HOST_PORT: CP_PORT,
};

function assert(cond, msg) {
  if (!cond) throw new Error(`COMPOSE E2E ASSERTION FAILED: ${msg}`);
}

async function waitForControlPlane() {
  for (let i = 0; i < 90; i += 1) {
    try {
      const res = await fetch(`${CP_URL}/healthz`);
      if (res.ok) return await res.json();
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error('Control Plane did not become healthy on http://127.0.0.1:4100/healthz');
}

async function main() {
  const startedAt = Date.now();
  try {
    console.log('[compose-e2e] 1. Clean slate: docker compose down -v...');
    execFileSync('docker', ['compose', 'down', '-v', '--remove-orphans'], { stdio: 'inherit', env: composeEnv });

    console.log('[compose-e2e] 2. Cold start: docker compose up -d --build...');
    execFileSync('docker', ['compose', 'up', '-d', '--build'], { stdio: 'inherit', env: composeEnv });

    const health = await waitForControlPlane();
    assert(health.persistence === 'postgres', `Expected postgres persistence, got ${JSON.stringify(health)}`);
    console.log(`[compose-e2e] 3. Control Plane healthy (persistence=${health.persistence}, objectStore=${health.objectStore})`);

    // Verify 4-Screen Fleet Console SPA is served at /
    const uiRes = await fetch(`${CP_URL}/`);
    assert(uiRes.ok && (await uiRes.text()).includes('<!doctype html>'), 'Fleet Console SPA missing at /');

    // Verify bootstrap seeded demo/sample-service project
    const { projects } = await fetch(`${CP_URL}/api/v1/projects`).then((r) => r.json());
    assert(projects.length >= 1, `Expected seeded demo project, got ${JSON.stringify(projects)}`);
    const project = projects.find((p) => p.forgeRepoId === 'demo/sample-service') ?? projects[0];
    console.log(`[compose-e2e] 4. Found seeded Gitea project: ${project.forgeRepoId} (${project.id})`);

    // Sync repo-native OpenSpec from container mirror
    const sync = await fetch(`${CP_URL}/api/v1/projects/${project.id}/sync-specs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    }).then((r) => r.json());
    const spec = sync.created?.[0] ?? sync.unchanged?.[0];
    assert(spec && spec.state === 'frozen', `Expected frozen first-change spec, got ${JSON.stringify(sync)}`);
    console.log(`[compose-e2e] 5. Synced frozen OpenSpec "${spec.changeKey}" @ ${sync.sourceSha.slice(0, 12)}`);

    // Dispatch via compose-demo workflow (real gateway-only sandbox -> real --network=none :ro verifier)
    const batch = await fetch(`${CP_URL}/api/v1/batches`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        projectId: project.id,
        specIds: [spec.id],
        templateSlug: 'compose-demo',
      }),
    }).then((r) => r.json());
    assert(batch.dispatchedCount === 1, `Batch dispatch failed: ${JSON.stringify(batch)}`);
    const runId = batch.runs[0].id;
    console.log(`[compose-e2e] 6. Dispatched run ${runId}; waiting for real Compose worker + Docker sandboxes...`);

    let evidence = null;
    for (let i = 0; i < 90; i += 1) {
      evidence = await fetch(`${CP_URL}/api/v1/runs/${runId}/evidence`).then((r) => r.json());
      if (evidence.run?.state === 'awaiting_review') break;
      if (evidence.run?.state === 'failed') {
        throw new Error(`Run failed inside Compose worker: ${JSON.stringify(evidence.tasks)}`);
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
    assert(
      evidence?.run?.state === 'awaiting_review',
      `Timed out waiting for awaiting_review; last state=${evidence?.run?.state}`,
    );
    assert(evidence.parsedDiff?.length > 0, 'Expected non-empty parsedDiff from sandboxed agent');
    const headSha = evidence.run.headSha;
    const diffSha = evidence.run.diffSha;
    console.log(`[compose-e2e] 7. Offline --network=none (:ro) verification PASSED! head=${headSha.slice(0, 12)}, diff=${diffSha.slice(0, 12)}`);

    // Approve & Publish REAL PR #1 to REAL Gitea container
    const approveRes = await fetch(`${CP_URL}/api/v1/runs/${runId}/approve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-actor-subject': 'lead@corp.internal' },
      body: JSON.stringify({
        expectedGeneration: evidence.run.generation,
        expectedHeadSha: headSha,
        expectedDiffSha: diffSha,
        publishNow: true,
      }),
    });
    const approveBody = await approveRes.json();
    assert(approveRes.ok && approveBody.ok && approveBody.pullRequest, `Approve/publish failed: ${JSON.stringify(approveBody)}`);
    console.log(`[compose-e2e] 8. Control Plane published PR #${approveBody.pullRequest.externalId}: ${approveBody.pullRequest.url}`);

    // Independently verify PR #1 and Exact-SHA Commit Status directly against REAL Gitea API!
    const giteaPr = await fetch(`${GITEA_URL}/api/v1/repos/demo/sample-service/pulls/${approveBody.pullRequest.externalId}`).then((r) => r.json());
    assert(giteaPr.state === 'open', `Expected Gitea PR open, got ${JSON.stringify(giteaPr)}`);
    assert(giteaPr.head?.sha === headSha, `Gitea PR head.sha ${giteaPr.head?.sha} !== attested ${headSha}`);

    const giteaStatuses = await fetch(`${GITEA_URL}/api/v1/repos/demo/sample-service/commits/${headSha}/statuses`).then((r) => r.json());
    const attestedCheck = Array.isArray(giteaStatuses)
      ? giteaStatuses.find((s) => s.context === 'aidevos-open / attested-delivery' && s.status === 'success')
      : null;
    assert(Boolean(attestedCheck), `Missing exact-SHA success status in Gitea: ${JSON.stringify(giteaStatuses)}`);

    const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
    assert(Number(elapsedSec) < 600, `Time-to-First-PR exceeded 10 minutes: ${elapsedSec}s`);
    console.log(
      `[compose-e2e] PASS: REAL Gitea PR #${giteaPr.number} (${giteaPr.html_url}) verified! head_sha=${headSha.slice(0, 12)} | attested Check=success | Cold-Start Time-to-First-PR=${elapsedSec}s (< 600s)`,
    );
  } catch (err) {
    console.error('[compose-e2e] ERROR:', err);
    try {
      execFileSync('docker', ['compose', 'logs', '--tail=60', 'bootstrap', 'control-plane', 'worker'], {
        stdio: 'inherit',
        env: composeEnv,
      });
    } catch {
      // ignore
    }
    process.exitCode = 1;
  } finally {
    console.log('[compose-e2e] Cleaning up Compose stack...');
    try {
      execFileSync('docker', ['compose', 'down', '-v', '--remove-orphans'], { stdio: 'ignore', env: composeEnv });
    } catch {
      // ignore
    }
  }
}

await main();
