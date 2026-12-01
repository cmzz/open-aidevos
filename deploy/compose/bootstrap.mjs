import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createDbPool, runMigrations } from '../../packages/db/dist/index.js';
import { pushGitRefSafely } from '../../packages/forge/dist/index.js';

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://aidevos:aidevos@postgres:5432/aidevos_open';
const GITEA_URL = (process.env.GITEA_URL ?? 'http://gitea:3000').replace(/\/+$/, '');
const GITEA_USER = process.env.GITEA_USER ?? 'demo';
const GITEA_PASS = process.env.GITEA_PASS ?? 'DemoPass123!';
const MIRROR_ROOT = process.env.MIRROR_ROOT ?? '/var/lib/aidevos/mirrors';
const OBJECT_STORE_ROOT = process.env.OBJECT_STORE_ROOT ?? '/var/lib/aidevos/objects';
const WORKSPACE_ROOT = process.env.SANDBOX_WORKSPACE_ROOT ?? '/var/lib/aidevos/workspaces';
const DEFAULT_ORG_ID = '00000000-0000-0000-0000-000000000001';
const DEMO_PROJECT_ID = '00000000-0000-0000-0000-000000000010';
const TOKEN_FILE = path.join(MIRROR_ROOT, '.gitea-token');

async function waitForPostgres(url) {
  for (let i = 0; i < 40; i += 1) {
    const pool = createDbPool(url);
    try {
      await pool.query('SELECT 1');
      return pool;
    } catch {
      await pool.end().catch(() => undefined);
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  throw new Error('PostgreSQL did not become ready in time');
}

async function waitForGiteaAdminReady(url, user, pass) {
  const basic = Buffer.from(`${user}:${pass}`).toString('base64');
  for (let i = 0; i < 60; i += 1) {
    try {
      const res = await fetch(`${url}/api/v1/user`, {
        headers: { authorization: `Basic ${basic}` },
      });
      if (res.ok) return true;
    } catch {
      // retry until gitea starts and admin user is created
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}

async function provisionGiteaTokenAndRepo(url, user, pass, repoDir) {
  const basic = Buffer.from(`${user}:${pass}`).toString('base64');
  let token = fs.existsSync(TOKEN_FILE) ? fs.readFileSync(TOKEN_FILE, 'utf8').trim() : '';

  if (!token) {
    const tokenName = `aidevos-bootstrap-${Date.now()}`;
    const tokRes = await fetch(`${url}/api/v1/users/${encodeURIComponent(user)}/tokens`, {
      method: 'POST',
      headers: {
        authorization: `Basic ${basic}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        name: tokenName,
        scopes: ['write:repository', 'write:user', 'write:issue'],
      }),
    });
    if (!tokRes.ok) {
      throw new Error(`Failed to create Gitea token (${tokRes.status}): ${await tokRes.text()}`);
    }
    const tokJson = await tokRes.json();
    token = tokJson.sha1;
    fs.mkdirSync(path.dirname(TOKEN_FILE), { recursive: true });
    fs.writeFileSync(TOKEN_FILE, `${token}\n`, { mode: 0o600 });
    console.log(`[bootstrap] Provisioned real Gitea PAT token -> ${TOKEN_FILE}`);
  }

  // Create demo/sample-service repo in Gitea (idempotent if already exists)
  const checkRepo = await fetch(`${url}/api/v1/repos/${encodeURIComponent(user)}/sample-service`, {
    headers: { authorization: `token ${token}` },
  });
  if (checkRepo.status === 404) {
    const createRes = await fetch(`${url}/api/v1/user/repos`, {
      method: 'POST',
      headers: {
        authorization: `token ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        name: 'sample-service',
        description: 'aidevos-open self-contained demo repository',
        default_branch: 'main',
        auto_init: false,
        private: false,
      }),
    });
    if (!createRes.ok && createRes.status !== 409) {
      throw new Error(`Failed to create Gitea repo (${createRes.status}): ${await createRes.text()}`);
    }
    console.log('[bootstrap] Created Gitea repository demo/sample-service');
  }

  // Push seeded main branch to Gitea safely via GIT_ASKPASS
  pushGitRefSafely({
    workdir: repoDir,
    remoteUrl: `${url}/${user}/sample-service.git`,
    localRef: 'refs/heads/main',
    remoteRef: 'refs/heads/main',
    username: user,
    token,
  });
  console.log('[bootstrap] Pushed seeded main branch (with first-change OpenSpec) to Gitea');
  return token;
}

function seedDemoGitRepository(repoDir) {
  if (fs.existsSync(path.join(repoDir, '.git'))) {
    console.log(`[bootstrap] Demo Git repo already seeded at ${repoDir}`);
    return;
  }
  fs.mkdirSync(path.join(repoDir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(repoDir, 'tests'), { recursive: true });
  fs.mkdirSync(path.join(repoDir, 'openspec', 'changes', 'first-change'), { recursive: true });

  fs.writeFileSync(
    path.join(repoDir, 'src', 'health.mjs'),
    'export function getHealth() { return { status: "ok" }; }\n',
  );
  fs.writeFileSync(
    path.join(repoDir, 'tests', 'health.test.mjs'),
    `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { getHealth } from '../src/health.mjs';\ntest('health returns ok', () => { assert.equal(getHealth().status, 'ok'); });\n`,
  );

  const templateDir = path.resolve('templates/openspec/first-change');
  if (fs.existsSync(templateDir)) {
    for (const file of fs.readdirSync(templateDir)) {
      fs.copyFileSync(
        path.join(templateDir, file),
        path.join(repoDir, 'openspec', 'changes', 'first-change', file),
      );
    }
  } else {
    fs.writeFileSync(
      path.join(repoDir, 'openspec', 'changes', 'first-change', 'proposal.md'),
      '# Proposal: First Change\n\n## Target Paths\n- `src/health.mjs`\n\n## Acceptance Criteria\n- Health endpoint includes version\n\n## Verification Commands\n- `node --test tests/health.test.mjs`\n',
    );
  }

  const git = (args) =>
    execFileSync(
      'git',
      ['-c', 'user.name=aidevos-demo', '-c', 'user.email=demo@aidevos-open.local', ...args],
      { cwd: repoDir, stdio: ['ignore', 'pipe', 'pipe'] },
    );
  git(['init', '-b', 'main']);
  git(['add', '-A']);
  git(['commit', '--no-gpg-sign', '-m', 'chore: seed first-change OpenSpec']);
  console.log(`[bootstrap] Seeded local demo Git repository at ${repoDir}`);
}

async function main() {
  console.log('[bootstrap] 1. Waiting for PostgreSQL 16...');
  const pool = await waitForPostgres(DATABASE_URL);
  try {
    const applied = await runMigrations(pool);
    console.log(
      `[bootstrap] 2. Migrations complete (${applied.length > 0 ? applied.join(', ') : 'up to date'})`,
    );

    await pool.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'aidevos_app') THEN
          CREATE ROLE aidevos_app LOGIN PASSWORD 'aidevos_app' NOSUPERUSER NOBYPASSRLS;
        END IF;
      END
      $$;
      GRANT USAGE ON SCHEMA public TO aidevos_app;
      GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO aidevos_app;
      GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO aidevos_app;
      GRANT EXECUTE ON FUNCTION resolve_project_by_forge_repo(text, text, text) TO aidevos_app;
    `);

    const demoRepoDir = path.join(MIRROR_ROOT, 'sample-service');
    seedDemoGitRepository(demoRepoDir);

    console.log(`[bootstrap] 3. Waiting for Gitea admin user "${GITEA_USER}" at ${GITEA_URL}...`);
    const giteaReady = await waitForGiteaAdminReady(GITEA_URL, GITEA_USER, GITEA_PASS);
    if (!giteaReady) {
      throw new Error(`Gitea admin user "${GITEA_USER}" did not become ready at ${GITEA_URL}`);
    }
    await provisionGiteaTokenAndRepo(GITEA_URL, GITEA_USER, GITEA_PASS, demoRepoDir);

    // Seed default org, quota, and demo Gitea project directly into Postgres
    await pool.query(
      `INSERT INTO orgs (id, slug) VALUES ($1, 'default') ON CONFLICT (id) DO NOTHING`,
      [DEFAULT_ORG_ID],
    );
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.org_id', $1, true)`, [DEFAULT_ORG_ID]);
      await client.query(
        `INSERT INTO quota_policies (org_id, max_active_tasks, max_queued_runs, max_run_seconds, max_cpu_millis, max_memory_mib)
         VALUES ($1, 20, 200, 3600, 4000, 4096) ON CONFLICT (org_id) DO NOTHING`,
        [DEFAULT_ORG_ID],
      );
      await client.query(
        `INSERT INTO projects (org_id, id, forge_kind, forge_instance, forge_repo_id, default_branch, forge_secret_ref, settings)
         VALUES ($1, $2, 'gitea', 'gitea:3000', 'demo/sample-service', 'main', $3, $4)
         ON CONFLICT (forge_instance, forge_repo_id) DO UPDATE
           SET forge_secret_ref = EXCLUDED.forge_secret_ref,
               settings = EXCLUDED.settings`,
        [
          DEFAULT_ORG_ID,
          DEMO_PROJECT_ID,
          `file://${TOKEN_FILE}`,
          JSON.stringify({ localRepoPath: demoRepoDir }),
        ],
      );
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    // Ensure non-root control-plane (uid=10001) & sandboxes (uid=10001) own shared volumes cleanly
    for (const dir of [MIRROR_ROOT, OBJECT_STORE_ROOT, WORKSPACE_ROOT]) {
      fs.mkdirSync(dir, { recursive: true });
      execFileSync('chown', ['-R', '10001:10001', dir]);
    }
    fs.chmodSync(TOKEN_FILE, 0o600);
    fs.chmodSync(WORKSPACE_ROOT, 0o777);

    console.log('[bootstrap] 4. Bootstrap complete: Postgres migrated, Gitea demo/sample-service ready, token provisioned!');
  } finally {
    await pool.end();
  }
}

await main();
