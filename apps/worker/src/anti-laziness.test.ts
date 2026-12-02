import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  SandboxHandle,
  SandboxProvider,
  SandboxResult,
} from '@aidevos-open/contracts';
import { extractCanonicalGitDiff } from '@aidevos-open/evidence';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  runWorkerOnce,
  type ClaimedPayload,
  type WorkerRuntimeConfig,
} from './index.js';

const temporaryDirectories: string[] = [];
const changeKey = 'anti-laziness-change';

type HydrateInput = Parameters<SandboxProvider['hydrate']>[0];
type StartInput = Parameters<SandboxProvider['start']>[0];

class FakeSandboxProvider implements SandboxProvider {
  readonly name = 'docker' as const;
  readonly hydrateInputs: HydrateInput[] = [];
  readonly startInputs: StartInput[] = [];

  constructor(
    private readonly result: SandboxResult = {
      exitCode: 0,
      timedOut: false,
      stdout: '',
      stderr: '',
    },
  ) {}

  async hydrate(input: HydrateInput): Promise<{ digest: string; uri: string }> {
    this.hydrateInputs.push(input);
    return input.source;
  }

  async start(input: StartInput): Promise<SandboxHandle> {
    this.startInputs.push(input);
    return {
      sandboxId: `sandbox-${this.startInputs.length}`,
      provider: this.name,
      attemptKey: `${input.attempt.orgId}:${input.attempt.runId}:${input.attempt.taskId}`,
      startedAt: new Date().toISOString(),
    };
  }

  async observe(): Promise<SandboxResult> {
    return this.result;
  }

  async *listManaged(): AsyncIterable<SandboxHandle> {
    yield* [];
  }

  async terminate(): Promise<void> {}
}

function makeTemporaryDirectory(prefix: string): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temporaryDirectories.push(directory);
  return directory;
}

function runGit(cwd: string, args: string[]): string {
  return execFileSync(
    'git',
    [
      '-c',
      'safe.directory=*',
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'user.name=aidevos-open-test',
      '-c',
      'user.email=test@aidevos-open.local',
      ...args,
    ],
    {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  ).trim();
}

function commitFiles(
  repository: string,
  message: string,
  files: Record<string, string | null>,
): string {
  for (const [relativePath, contents] of Object.entries(files)) {
    const filePath = path.join(repository, relativePath);
    if (contents === null) {
      fs.rmSync(filePath, { force: true });
      continue;
    }
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, contents);
  }
  runGit(repository, ['add', '-A']);
  const commitArgs = ['commit', '--no-gpg-sign'];
  if (Object.keys(files).length === 0) commitArgs.push('--allow-empty');
  commitArgs.push('-m', message);
  runGit(repository, commitArgs);
  return runGit(repository, ['rev-parse', 'HEAD']);
}

function workerConfig(root: string): WorkerRuntimeConfig {
  return {
    workerId: 'worker-anti-laziness-test',
    controlPlaneUrl: 'http://control-plane.test',
    objectStoreRoot: path.join(root, 'objects'),
    workspaceRoot: path.join(root, 'scratch'),
    sandboxImage: 'node:test',
    concurrency: 1,
    leaseSeconds: 60,
    heartbeatSeconds: 3600,
    pollIntervalMs: 1000,
  };
}

function installFetch(claimed: ClaimedPayload): {
  completions: Array<Record<string, unknown>>;
  logStages: string[];
} {
  const completions: Array<Record<string, unknown>> = [];
  const logStages: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = String(input);
      const serializedBody = typeof init?.body === 'string' ? init.body : '';
      const body = serializedBody
        ? (JSON.parse(serializedBody) as Record<string, unknown>)
        : {};
      if (url.endsWith('/worker/claim')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ claimed }),
        };
      }
      if (url.endsWith('/worker/complete')) {
        completions.push(body);
      }
      if (url.endsWith('/worker/logs')) {
        logStages.push(String(body.stage));
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true }),
      };
    }),
  );
  return { completions, logStages };
}

function createVerificationFixture(input: {
  proposalTargetPaths: readonly string[];
  candidateFiles: Record<string, string | null>;
  forgeRepoId?: string;
  enforceAntiLaziness?: boolean;
}): {
  claimed: ClaimedPayload;
  root: string;
} {
  const root = makeTemporaryDirectory('aidevos-anti-laziness-');
  const repository = path.join(root, 'repository');
  const objectStoreRoot = path.join(root, 'objects');
  const bundlesDirectory = path.join(objectStoreRoot, 'bundles');
  fs.mkdirSync(repository, { recursive: true });
  fs.mkdirSync(bundlesDirectory, { recursive: true });
  runGit(repository, ['init']);

  const proposalMarkdown = [
    '# Proposal: Deterministic anti-laziness fixture',
    '',
    '## Target Paths',
    ...input.proposalTargetPaths.map((targetPath) => `- \`${targetPath}\``),
    '',
    '## Verification Commands',
    '- `node --test`',
    '',
  ].join('\n');
  const baseSha = commitFiles(repository, 'base', {
    [`openspec/changes/${changeKey}/proposal.md`]: proposalMarkdown,
    'src/parser.ts': 'export const parserVersion = 1;\n',
    'tests/parser.test.ts': "import { parserVersion } from '../src/parser.js';\n\nif (parserVersion !== 1) process.exit(1);\n",
    'src/health.mjs': 'export const status = "base";\n',
    'tests/health.test.mjs': "if ((await import('../src/health.mjs')).status !== 'base') process.exit(1);\n",
  });
  const headSha = commitFiles(repository, 'candidate', input.candidateFiles);
  const bundlePath = path.join(bundlesDirectory, 'candidate.bundle');
  runGit(repository, ['bundle', 'create', bundlePath, 'HEAD']);
  const diff = extractCanonicalGitDiff({
    workdir: repository,
    baseSha,
    headSha,
  });

  const claimed: ClaimedPayload = {
    run: {
      id: 'run-anti-laziness',
      orgId: 'org-1',
      projectId: 'project-1',
      specChangeKey: changeKey,
      baseSha,
      headSha,
      diffSha: diff.diffSha,
      generation: 1,
    },
    task: {
      id: 'task-anti-laziness',
      nodeKey: 'verify',
      kind: 'script',
      generation: 1,
      leaseEpoch: 1,
      input: {
        commands: ['node --test'],
        enforceAntiLaziness: input.enforceAntiLaziness,
      },
    },
    project: {
      id: 'project-1',
      forgeRepoId: input.forgeRepoId ?? 'example/service',
      localRepoPath: repository,
    },
    candidateBundleUri: `file://${bundlePath}`,
    previousFailureFeedback: [],
  };

  return { claimed, root };
}

afterEach(() => {
  vi.unstubAllGlobals();
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe('045 worker offline anti-laziness verification', () => {
  it('rejects a missing target and 0-test source candidate with actionable g2 rework', async () => {
    const fixture = createVerificationFixture({
      proposalTargetPaths: ['src/parser.ts', 'tests/parser.test.ts'],
      candidateFiles: {
        'src/parser.ts': 'export const parserVersion = 2;\n',
      },
    });
    const provider = new FakeSandboxProvider();
    const { completions } = installFetch(fixture.claimed);

    const result = await runWorkerOnce({
      config: workerConfig(fixture.root),
      sandboxProvider: provider,
    });

    expect(result).toEqual({
      processed: true,
      nodeKey: 'verify',
      status: 'failed',
    });
    expect(provider.hydrateInputs).toHaveLength(0);
    expect(provider.startInputs).toHaveLength(0);
    expect(completions[0]).toMatchObject({
      status: 'failed',
      failureCode: 'anti_laziness_gate_failed',
      headSha: fixture.claimed.run.headSha,
      diffSha: fixture.claimed.run.diffSha,
      exitCode: 1,
    });

    const output = completions[0]?.output as Record<string, unknown>;
    expect(output.changedFiles).toEqual(['src/parser.ts']);
    expect(output.declaredTargetPaths).toEqual(['src/parser.ts', 'tests/parser.test.ts']);
    const antiLaziness = output.antiLaziness as {
      allowed: boolean;
      violations: Array<{ code: string; path?: string; message: string }>;
    };
    expect(antiLaziness.allowed).toBe(false);
    expect(antiLaziness.violations.map((violation) => violation.code)).toEqual([
      'MISSING_TARGET_PATH',
      'MISSING_TEST_DELTA',
    ]);
    expect(String(output.logs)).toContain('generation g2');
    expect(String(output.logs)).toContain('MISSING_TARGET_PATH tests/parser.test.ts');
    expect(String(output.logs)).toContain('MISSING_TEST_DELTA src/parser.ts');
  });

  it('approves a complete candidate that changes declared sources and tests', async () => {
    const fixture = createVerificationFixture({
      proposalTargetPaths: ['src/parser.ts', 'tests/parser.test.ts'],
      candidateFiles: {
        'src/parser.ts': 'export const parserVersion = 2;\n',
        'tests/parser.test.ts': "import { parserVersion } from '../src/parser.js';\n\nif (parserVersion !== 2) process.exit(1);\n",
      },
    });
    const provider = new FakeSandboxProvider();
    const { completions } = installFetch(fixture.claimed);

    const result = await runWorkerOnce({
      config: workerConfig(fixture.root),
      sandboxProvider: provider,
    });

    expect(result).toEqual({
      processed: true,
      nodeKey: 'verify',
      status: 'succeeded',
    });
    expect(provider.hydrateInputs).toHaveLength(1);
    expect(provider.startInputs).toHaveLength(1);
    expect(completions[0]).toMatchObject({
      status: 'succeeded',
      exitCode: 0,
      output: {
        commands: ['node --test'],
      },
    });
  });

  it('preserves the compose-demo source-only fixture', async () => {
    const fixture = createVerificationFixture({
      proposalTargetPaths: ['src/health.mjs'],
      candidateFiles: {
        'src/health.mjs': 'export const status = "ok";\n',
      },
      forgeRepoId: 'demo/sample-service',
    });
    const provider = new FakeSandboxProvider();
    const { completions } = installFetch(fixture.claimed);

    const result = await runWorkerOnce({
      config: workerConfig(fixture.root),
      sandboxProvider: provider,
    });

    expect(result.status).toBe('succeeded');
    expect(provider.startInputs).toHaveLength(1);
    expect(completions[0]).toMatchObject({ status: 'succeeded' });
  });

  it('keeps empty synthetic candidates compatible unless explicitly enforced', async () => {
    const fixture = createVerificationFixture({
      proposalTargetPaths: [],
      candidateFiles: {},
      enforceAntiLaziness: true,
    });
    const provider = new FakeSandboxProvider();
    const { completions } = installFetch(fixture.claimed);

    const result = await runWorkerOnce({
      config: workerConfig(fixture.root),
      sandboxProvider: provider,
    });

    expect(result.status).toBe('failed');
    expect(completions[0]).toMatchObject({
      failureCode: 'anti_laziness_gate_failed',
      output: {
        antiLaziness: {
          violations: [
            {
              code: 'EMPTY_CANDIDATE_DIFF',
              message: 'Candidate diff is empty; implementation changes are required.',
            },
          ],
        },
      },
    });
  });
});
