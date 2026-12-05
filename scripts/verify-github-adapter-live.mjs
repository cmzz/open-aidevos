import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const forgeModuleUrl = pathToFileURL(
  resolve(repositoryRoot, 'packages/forge/dist/index.js'),
).href;
const secretResolverModuleUrl = pathToFileURL(
  resolve(repositoryRoot, 'packages/forge/dist/secret-resolver.js'),
).href;

async function importBuiltForge() {
  try {
    return await import(forgeModuleUrl);
  } catch (error) {
    throw new Error(
      `Cannot import built Forge adapters. Run pnpm build first: ${error.message}`,
    );
  }
}

async function runSelfCheck() {
  const { GitHubForgeAdapter, GitLabForgeAdapter, createRetryingFetchClient } =
    await importBuiltForge();
  const { DefaultSecretResolver } = await import(secretResolverModuleUrl);

  const githubRequests = [];
  const github = new GitHubForgeAdapter('github', async () => 'pat', {
    async request(request) {
      githubRequests.push(request);
      return request.url.endsWith('/check-runs')
        ? { status: 403, json: null }
        : { status: 201, json: null };
    },
  });
  await github.writeCheck({
    repo: {
      forgeKind: 'github',
      instance: 'github.com',
      id: 'acme/api',
    },
    headSha: 'a'.repeat(40),
    name: 'verification',
    status: 'completed',
    conclusion: 'success',
    summary: 'Exact SHA verified',
  });
  assert.equal(githubRequests.length, 2);
  assert.equal(
    githubRequests[1].url,
    `https://api.github.com/repos/acme/api/statuses/${'a'.repeat(40)}`,
  );
  assert.deepEqual(JSON.parse(githubRequests[1].body), {
    state: 'success',
    context: 'verification',
    description: 'Exact SHA verified',
  });

  let retryRequests = 0;
  const retryDelays = [];
  const retryingClient = createRetryingFetchClient(
    {
      async request() {
        retryRequests += 1;
        return retryRequests === 1
          ? { status: 503, json: null, headers: { 'retry-after': '1' } }
          : { status: 200, json: { ok: true } };
      },
    },
    {
      sleep: async (delayMs) => {
        retryDelays.push(delayMs);
      },
    },
  );
  const retryResponse = await retryingClient.request({
    url: 'https://forge.example/api/read',
    method: 'GET',
    headers: {},
  });
  assert.equal(retryResponse.status, 200);
  assert.equal(retryRequests, 2);
  assert.deepEqual(retryDelays, [1_000]);

  const gitLabRequests = [];
  const gitLab = new GitLabForgeAdapter(async () => 'token', {
    async request(request) {
      gitLabRequests.push(request);
      if (request.url.includes('/users?username=')) {
        return {
          status: 200,
          json: [{ username: 'DEV.USER', id: 42 }],
        };
      }
      return {
        status: 200,
        json: {
          username: 'DEV.USER',
          id: 42,
          access_level: 30,
        },
      };
    },
  });
  const actorAccess = await gitLab.readActorAccess(
    {
      forgeKind: 'gitlab',
      instance: 'gitlab.example',
      id: 'platform/core',
    },
    {
      login: 'dev.user',
      id: 'external-id',
      actorType: 'human',
    },
  );
  assert.deepEqual(actorAccess, {
    login: 'DEV.USER',
    id: 42,
    actorType: 'human',
    permission: 'write',
  });
  assert.equal(gitLabRequests.length, 2);
  assert.match(gitLabRequests[0].url, /\/users\?username=dev\.user$/);
  assert.match(gitLabRequests[1].url, /\/members\/all\/42$/);

  const vaultToken = 'root-token';
  const vaultSecretValue = 'vault-secret-value';
  let vaultRequestUrl = '';
  let vaultRequestHeaders = new Headers();
  const secretResolver = new DefaultSecretResolver(
    {
      VAULT_ADDR: 'https://vault.example',
      VAULT_TOKEN: vaultToken,
      VAULT_NAMESPACE: 'engineering/platform',
    },
    async (input, init) => {
      vaultRequestUrl = String(input);
      vaultRequestHeaders = new Headers(init?.headers);
      return new Response(
        JSON.stringify({
          data: {
            data: {
              token: vaultSecretValue,
            },
          },
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      );
    },
  );
  const vaultSecret = await secretResolver.resolve('vault://forge/teams/platform');
  assert.equal(vaultSecret, vaultSecretValue);
  assert.equal(
    vaultRequestUrl,
    'https://vault.example/v1/forge/data/teams/platform',
  );
  assert.equal(vaultRequestHeaders.get('x-vault-token'), vaultToken);
  assert.equal(
    vaultRequestHeaders.get('x-vault-namespace'),
    'engineering/platform',
  );

  console.log(
    '[github-adapter] PASS: GitHub fallback, retry, GitLab lookup, and Vault self-check completed.',
  );
}

async function fetchGitHubJson(url, token) {
  const response = await fetch(url, {
    method: 'GET',
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
    },
    signal: AbortSignal.timeout(10_000),
  });
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    throw new Error(`GitHub returned invalid JSON from ${url} (${response.status})`);
  }
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`GitHub read-only probe failed (${response.status}) for ${url}`);
  }
  return body;
}

async function runLiveCheck() {
  const token = process.env.GITHUB_TOKEN;
  const testRepo = process.env.GITHUB_TEST_REPO;
  if (!token || !testRepo) {
    throw new Error(
      'Live verification requires both GITHUB_TOKEN and GITHUB_TEST_REPO.',
    );
  }
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(testRepo)) {
    throw new Error('GITHUB_TEST_REPO must use the owner/repository format.');
  }

  const apiBase = (process.env.GITHUB_API_URL ?? 'https://api.github.com')
    .replace(/\/+$/, '');
  const repository = await fetchGitHubJson(
    `${apiBase}/repos/${testRepo}`,
    token,
  );
  const defaultBranch = repository.default_branch;
  if (typeof defaultBranch !== 'string' || !defaultBranch) {
    throw new Error('GitHub repository response is missing default_branch.');
  }
  const commit = await fetchGitHubJson(
    `${apiBase}/repos/${testRepo}/commits/${encodeURIComponent(defaultBranch)}`,
    token,
  );
  if (
    typeof commit.sha !== 'string' ||
    !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(commit.sha)
  ) {
    throw new Error('GitHub commit response is missing a valid exact SHA.');
  }

  console.log(
    `[github-adapter] PASS: read-only GitHub probe verified ${testRepo}@${commit.sha}.`,
  );
}

async function main() {
  const args = process.argv.slice(2).filter((argument) => argument !== '--');
  if (args.includes('--help')) {
    console.log(
      'Usage: node scripts/verify-github-adapter-live.mjs [--self-check | --live]',
    );
    return;
  }
  if (args.some((argument) => !['--self-check', '--live'].includes(argument))) {
    throw new Error(
      `Unknown argument: ${args.find((argument) => !['--self-check', '--live'].includes(argument))}`,
    );
  }
  if (args.includes('--self-check') && args.includes('--live')) {
    throw new Error('--self-check and --live are mutually exclusive.');
  }
  if (args.includes('--self-check')) {
    await runSelfCheck();
    return;
  }
  if (args.includes('--live')) {
    await runLiveCheck();
    return;
  }
  if (process.env.GITHUB_TOKEN && process.env.GITHUB_TEST_REPO) {
    await runLiveCheck();
    return;
  }
  console.log(
    '[github-adapter] Live credentials are not configured; running offline self-check.',
  );
  await runSelfCheck();
}

try {
  await main();
} catch (error) {
  console.error(`[github-adapter] FAIL: ${error.message}`);
  process.exitCode = 1;
}
