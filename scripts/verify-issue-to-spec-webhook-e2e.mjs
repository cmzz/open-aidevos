import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildControlPlaneApp } from '../apps/control-plane/dist/app.js';
import { InMemoryIssueIntakeRepository } from '../apps/control-plane/dist/issue-intake-store.js';
import { GiteaForgeAdapter } from '../packages/forge/dist/index.js';
import { computeBundleShaOverFiles } from '../packages/openspec/dist/index.js';

const changeKey = '048b-gitea-webhook-e2e';
const issueNumber = '1048';
const reviewId = '1048';
const webhookSecret = crypto.randomBytes(32).toString('hex');
const forgeRepoId = 'self-check/webhook-e2e';
const forgeInstance = '127.0.0.1:3000';

class SelfCheckGiteaAdapter extends GiteaForgeAdapter {
  async capabilities(repo) {
    return {
      ...(await super.capabilities(repo)),
      supportsProtectedLandingProof: true,
    };
  }

  async readRef() {
    return null;
  }
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(`ASSERTION FAILED: ${message}`);
  }
}

function runGit(repository, args, options = {}) {
  return execFileSync('git', ['-C', repository, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    ...options,
  }).trim();
}

function normalizeText(content) {
  return content.replace(/\r\n/g, '\n');
}

function sha256Text(content) {
  return crypto.createHash('sha256').update(normalizeText(content)).digest('hex');
}

function readSpecFiles(repository) {
  const changeDirectory = path.join(repository, 'openspec', 'changes', changeKey);
  const files = [];
  const visit = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true }).sort((left, right) =>
      left.name.localeCompare(right.name),
    )) {
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        visit(entryPath);
        continue;
      }
      if (!entry.isFile()) {
        continue;
      }
      const relativePath = path.relative(changeDirectory, entryPath).replaceAll(path.sep, '/');
      const content = fs.readFileSync(entryPath, 'utf8');
      files.push({
        relativePath,
        content: normalizeText(content),
        sizeBytes: Buffer.byteLength(normalizeText(content), 'utf8'),
      });
    }
  };
  visit(changeDirectory);
  return files;
}

function landingProofFor(files) {
  return {
    files: files.map((file) => ({
      path: `openspec/changes/${changeKey}/${file.relativePath}`,
      sha256: sha256Text(file.content),
    })),
    bundleSha: computeBundleShaOverFiles(changeKey, files),
  };
}

function writeOpenSpec(repository, variant) {
  const changeDirectory = path.join(repository, 'openspec', 'changes', changeKey);
  fs.mkdirSync(changeDirectory, { recursive: true });
  const title = variant === 'authentic'
    ? 'Gitea Webhook Landing Proof E2E'
    : 'Gitea Webhook Landing Proof E2E Tampered Candidate';
  const criterion = variant === 'authentic'
    ? 'Authentic merged OpenSpec evidence verifies and dispatches one implementation run.'
    : 'Mismatched merged OpenSpec evidence is rejected fail-closed.';
  fs.writeFileSync(
    path.join(changeDirectory, 'proposal.md'),
    [
      `# Proposal: ${title}`,
      '',
      '## Target Paths',
      '- `scripts/verify-issue-to-spec-webhook-e2e.mjs`',
      '',
      '## Acceptance Criteria',
      `- ${criterion}`,
      '',
      '## Verification Commands',
      '- `pnpm test`',
      '',
    ].join('\n'),
  );
  fs.writeFileSync(
    path.join(changeDirectory, 'tasks.md'),
    [
      '# Tasks',
      '',
      `- [x] ${criterion}`,
      '',
    ].join('\n'),
  );
}

function webhookRequest(input) {
  const payload = {
    action: 'closed',
    number: Number(reviewId),
    pull_request: {
      number: Number(reviewId),
      merged: true,
      state: 'closed',
      merge_commit_sha: input.mergeCommitSha,
      head: {
        sha: input.headSha,
      },
      base: {
        ref: 'main',
      },
    },
    merge_commit_sha: input.mergeCommitSha,
    repository: {
      full_name: forgeRepoId,
      html_url: `http://${forgeInstance}/${forgeRepoId}`,
    },
    sender: {
      login: 'maintainer',
    },
    ...(input.landingProof ? { landingProof: input.landingProof } : {}),
  };
  const rawBody = JSON.stringify(payload);
  const signature = crypto
    .createHmac('sha256', webhookSecret)
    .update(rawBody)
    .digest('hex');
  return {
    rawBody,
    headers: {
      'content-type': 'application/json',
      'x-gitea-event': 'pull_request',
      'x-gitea-delivery': input.deliveryId,
      'x-gitea-signature': signature,
    },
    payload,
  };
}

async function sendWebhook(app, request) {
  return app.inject({
    method: 'POST',
    url: '/api/v1/webhooks/gitea',
    headers: request.headers,
    payload: request.rawBody,
  });
}

async function implementationRuns(app) {
  const response = await app.inject({ method: 'GET', url: '/api/v1/runs' });
  assert(response.statusCode === 200, `GET /api/v1/runs returned HTTP ${response.statusCode}`);
  const body = response.json();
  return (body.runs ?? []).filter((run) => run.runKind === 'implementation');
}

async function runSelfCheck() {
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-issue-webhook-e2e-'));
  const repository = path.join(temporaryRoot, 'repository');
  const objectStoreRoot = path.join(temporaryRoot, 'objects');
  fs.mkdirSync(repository, { recursive: true });
  let app;
  try {
    runGit(repository, ['init', '-b', 'main']);
    runGit(repository, ['config', 'user.email', 'self-check@local']);
    runGit(repository, ['config', 'user.name', 'Self Check']);
    writeOpenSpec(repository, 'tampered');
    const tamperedFiles = readSpecFiles(repository);
    runGit(repository, ['add', 'openspec']);
    runGit(repository, ['commit', '-m', 'tampered landing candidate']);
    const tamperedSha = runGit(repository, ['rev-parse', 'HEAD']);

    writeOpenSpec(repository, 'authentic');
    const authenticFiles = readSpecFiles(repository);
    runGit(repository, ['add', 'openspec']);
    runGit(repository, ['commit', '-m', 'authentic landing candidate']);
    const authenticSha = runGit(repository, ['rev-parse', 'HEAD']);
    assert(tamperedSha !== authenticSha, 'tampered and authentic merge SHAs must differ');

    const tamperedProof = landingProofFor(tamperedFiles);
    const authenticProof = landingProofFor(authenticFiles);
    const issueIntakeRepository = new InMemoryIssueIntakeRepository();
    const adapter = new SelfCheckGiteaAdapter(async () => '');
    const previousVitest = process.env.VITEST;
    process.env.VITEST = 'true';
    try {
      app = buildControlPlaneApp({
        authMode: 'dev',
        objectStoreRoot,
        issueIntakeRepository,
        forgeAdapters: [adapter],
        webhookSecrets: { gitea: webhookSecret },
        logger: false,
      });
    } finally {
      if (previousVitest === undefined) {
        delete process.env.VITEST;
      } else {
        process.env.VITEST = previousVitest;
      }
    }

    const projectResponse = await app.inject({
      method: 'POST',
      url: '/api/v1/projects',
      payload: {
        forgeKind: 'gitea',
        forgeInstance,
        forgeRepoId,
        defaultBranch: 'main',
        localRepoPath: repository,
      },
    });
    assert(projectResponse.statusCode === 201, `project registration returned HTTP ${projectResponse.statusCode}`);
    const project = projectResponse.json();
    const intake = await issueIntakeRepository.upsertIntake({
      orgId: project.orgId,
      id: crypto.randomUUID(),
      projectId: project.id,
      sourceKind: 'forge_issue',
      externalIssueId: issueNumber,
      issueNumber,
      issueUrl: `http://${forgeInstance}/${forgeRepoId}/issues/${issueNumber}`,
      title: 'Signed Gitea webhook landing proof',
      reservedChangeKey: changeKey,
      profile: 'feature',
      phase: 'spec_pr_open',
      autoImplRequested: true,
      metadata: {
        authoringReviewId: reviewId,
        authoringHeadSha: authenticSha,
        generation: 1,
        reworkLeft: 2,
        attestedLandingProof: {
          attestedFiles: authenticProof.files,
          attestedBundleSha: authenticProof.bundleSha,
        },
      },
    });
    assert(intake.phase === 'spec_pr_open', 'issue intake must start in spec_pr_open');
    assert(intake.autoImplRequested === true, 'issue intake must request automatic implementation');

    const tamperedRequest = webhookRequest({
      deliveryId: 'self-check-tampered-merge',
      headSha: authenticSha,
      mergeCommitSha: tamperedSha,
      landingProof: {
        landingFiles: tamperedProof.files,
        landingBundleSha: tamperedProof.bundleSha,
      },
    });
    assert(
      tamperedRequest.payload.merge_commit_sha === tamperedSha &&
        tamperedRequest.payload.merge_commit_sha !== authenticSha,
      'tampered payload must carry the mismatched merge_commit_sha',
    );
    const tamperedResponse = await sendWebhook(app, tamperedRequest);
    assert(tamperedResponse.statusCode === 412, `tampered webhook returned HTTP ${tamperedResponse.statusCode}`);
    const tamperedBody = tamperedResponse.json();
    assert(tamperedBody.accepted === false, 'tampered webhook must be rejected');
    assert(tamperedBody.error === 'spec_landing_proof_failed', 'tampered webhook must fail landing proof');
    assert(tamperedBody.landingProof?.verified === false, 'tampered landing proof must remain unverified');
    assert((await implementationRuns(app)).length === 0, 'tampered webhook must create zero runs');

    const authenticRequest = webhookRequest({
      deliveryId: 'self-check-authentic-merge',
      headSha: authenticSha,
      mergeCommitSha: authenticSha,
    });
    assert(
      authenticRequest.payload.merge_commit_sha === authenticSha,
      'authentic payload must carry the merged commit SHA',
    );
    const authenticResponse = await sendWebhook(app, authenticRequest);
    assert(authenticResponse.statusCode === 200, `authentic webhook returned HTTP ${authenticResponse.statusCode}`);
    const authenticBody = authenticResponse.json();
    assert(authenticBody.accepted === true, 'authentic webhook must be accepted');
    assert(authenticBody.landingProof?.verified === true, 'authentic landing proof must verify');
    assert(authenticBody.handoff?.path === 'auto_impl', 'authentic webhook must use auto_impl handoff');
    const runsCreated = (await implementationRuns(app)).length;
    assert(runsCreated >= 1, `authentic webhook must create at least one implementation run, got ${runsCreated}`);

    console.log('[issue-webhook-e2e] PASS: tampered merge_commit_sha rejected with HTTP 412 and zero runs');
    console.log('[issue-webhook-e2e] PASS: X-Gitea-Signature verified for authentic review_merged');
    console.log('[issue-webhook-e2e] PASS: spec_landing_proof_verified and auto-impl dispatch created runs');
    console.log(`[issue-webhook-e2e] PASS: generation g1, runsCreated=${runsCreated}`);
  } finally {
    if (app) {
      await app.close();
    }
    fs.rmSync(temporaryRoot, { recursive: true, force: true });
  }
}

function liveBaseUrl(envName, defaultPort) {
  const configured = process.env[envName];
  if (configured && /^https?:\/\//.test(configured)) {
    return configured.replace(/\/+$/, '');
  }
  return `http://127.0.0.1:${configured || defaultPort}`;
}

async function fetchJson(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    signal: AbortSignal.timeout(5000),
  });
  const text = await response.text();
  let body;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = { raw: text };
  }
  return { response, body };
}

async function runLiveCheck() {
  const controlPlaneUrl = liveBaseUrl('CONTROL_PLANE_HOST_PORT', 4100);
  const giteaUrl = liveBaseUrl('GITEA_HOST_PORT', 3000);
  const health = await fetchJson(`${controlPlaneUrl}/healthz`);
  assert(health.response.status === 200, `Control Plane /healthz returned HTTP ${health.response.status}`);
  assert(health.body?.status === 'ok', 'Control Plane /healthz must report status ok');
  console.log(`[issue-webhook-e2e] PASS: Control Plane health ${controlPlaneUrl}/healthz`);

  const giteaVersion = await fetchJson(`${giteaUrl}/api/v1/version`);
  assert(giteaVersion.response.status === 200, `Gitea /api/v1/version returned HTTP ${giteaVersion.response.status}`);
  assert(giteaVersion.body?.version, 'Gitea version endpoint must return a version');
  console.log(`[issue-webhook-e2e] PASS: Gitea health ${giteaUrl}/api/v1/version`);

  const capacity = await fetchJson(`${controlPlaneUrl}/api/v1/capacity`);
  assert(capacity.response.status === 200, `GET /api/v1/capacity returned HTTP ${capacity.response.status}`);
  assert(Array.isArray(capacity.body?.quotaPolicies), 'GET /api/v1/capacity must return quotaPolicies');
  console.log('[issue-webhook-e2e] PASS: GET /api/v1/capacity returned HTTP 200');

  const liveSecret = process.env.GITEA_WEBHOOK_SECRET;
  if (!liveSecret) {
    console.log('[issue-webhook-e2e] SKIP: GITEA_WEBHOOK_SECRET is not supplied; live signed webhook delivery was not sent');
    console.log('[issue-webhook-e2e] PASS: live endpoints verified with clear signed-webhook fallback diagnostics');
    return;
  }

  const rawBody = JSON.stringify({
    action: 'closed',
    number: 0,
    pull_request: {
      number: 0,
      merged: false,
      state: 'closed',
      head: { sha: '0'.repeat(40) },
      base: { ref: 'main' },
    },
    repository: {
      full_name: 'aidevos/verify-issue-webhook-e2e-live',
      html_url: `${giteaUrl}/aidevos/verify-issue-webhook-e2e-live`,
    },
    sender: { login: 'live-verifier' },
  });
  const signature = crypto.createHmac('sha256', liveSecret).update(rawBody).digest('hex');
  const webhook = await fetchJson(`${controlPlaneUrl}/api/v1/webhooks/gitea`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-gitea-event': 'pull_request',
      'x-gitea-delivery': crypto.randomUUID(),
      'x-gitea-signature': signature,
    },
    body: rawBody,
  });
  assert(webhook.response.status >= 200 && webhook.response.status < 300, `live signed webhook returned HTTP ${webhook.response.status}`);
  assert(webhook.body?.accepted === true, 'live signed webhook must be accepted');
  console.log('[issue-webhook-e2e] PASS: live X-Gitea-Signature webhook verification accepted');
}

async function main() {
  const args = process.argv.slice(2).filter((argument) => argument !== '--');
  if (args.includes('--help')) {
    console.log('Usage: node scripts/verify-issue-to-spec-webhook-e2e.mjs [--self-check]');
    return;
  }
  if (args.some((argument) => argument !== '--self-check')) {
    throw new Error(`Unknown argument: ${args.find((argument) => argument !== '--self-check')}`);
  }
  if (args.includes('--self-check')) {
    await runSelfCheck();
    return;
  }
  await runLiveCheck();
}

await main();
