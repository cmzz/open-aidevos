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
const changeKey = '047a-capacity-api-and-worker-auditor-wiring';

type HydrateInput = Parameters<SandboxProvider['hydrate']>[0];
type StartInput = Parameters<SandboxProvider['start']>[0];

class FakeSandboxProvider implements SandboxProvider {
  readonly name = 'docker' as const;
  readonly startInputs: StartInput[] = [];

  constructor(private readonly stdout: string) {}

  async hydrate(input: HydrateInput): Promise<{ digest: string; uri: string }> {
    return input.source;
  }

  async start(input: StartInput): Promise<SandboxHandle> {
    this.startInputs.push(input);
    return {
      sandboxId: `review-${this.startInputs.length}`,
      provider: this.name,
      attemptKey: `${input.attempt.orgId}:${input.attempt.runId}:${input.attempt.taskId}`,
      startedAt: new Date().toISOString(),
    };
  }

  async observe(): Promise<SandboxResult> {
    return {
      exitCode: 0,
      timedOut: false,
      stdout: this.stdout,
      stderr: '',
    };
  }

  async *listManaged(): AsyncIterable<SandboxHandle> {
    yield* [];
  }

  async terminate(): Promise<void> {}
}

function makeTemporaryDirectory(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-cross-review-'));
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
  files: Record<string, string>,
): string {
  for (const [relativePath, contents] of Object.entries(files)) {
    const filePath = path.join(repository, relativePath);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, contents);
  }
  runGit(repository, ['add', '-A']);
  runGit(repository, ['commit', '--no-gpg-sign', '-m', message]);
  return runGit(repository, ['rev-parse', 'HEAD']);
}

function createCrossReviewFixture(): {
  claimed: ClaimedPayload;
  config: WorkerRuntimeConfig;
} {
  const root = makeTemporaryDirectory();
  const repository = path.join(root, 'repository');
  const bundlesDirectory = path.join(root, 'objects', 'bundles');
  fs.mkdirSync(repository, { recursive: true });
  fs.mkdirSync(bundlesDirectory, { recursive: true });
  runGit(repository, ['init']);

  const baseSha = commitFiles(repository, 'base', {
    [`openspec/changes/${changeKey}/proposal.md`]: [
      '# Proposal: Capacity API and worker auditor wiring',
      '',
      '## Target Paths',
      '- `src/service.ts`',
      '',
      '## Acceptance Criteria',
      '- The service preserves fail-closed verification.',
      '',
      '## Verification Commands',
      '- `pnpm test`',
      '',
    ].join('\n'),
    [`openspec/changes/${changeKey}/tasks.md`]: '- [x] Preserve fail-closed verification\n',
    'AGENTS.md': '# Guardrails\n\nFail-closed verification is mandatory.\n',
    'src/service.ts': "export const mode = 'base';\n",
  });
  const headSha = commitFiles(repository, 'candidate', {
    'src/service.ts': "export const mode = 'candidate';\n",
  });
  const bundlePath = path.join(bundlesDirectory, 'candidate.bundle');
  runGit(repository, ['bundle', 'create', bundlePath, 'HEAD']);
  const diff = extractCanonicalGitDiff({ workdir: repository, baseSha, headSha });

  const claimed: ClaimedPayload = {
    run: {
      id: 'run-cross-review',
      orgId: 'org-review',
      projectId: 'project-review',
      specChangeKey: changeKey,
      baseSha,
      headSha,
      diffSha: diff.diffSha,
      generation: 1,
    },
    task: {
      id: 'task-cross-review',
      nodeKey: 'cross_review',
      kind: 'agent',
      generation: 1,
      leaseEpoch: 1,
      input: {
        backend: 'codex',
        model: 'auto/gpt-5.6-sol',
        modelRoute: 'review-independent',
        readOnly: true,
        role: 'cross_review',
        implementerBackend: 'codex',
        implementerModel: '1zheai/mimo-v2.6-pro',
        targetPaths: ['src/service.ts'],
      },
    },
    project: {
      id: 'project-review',
      forgeRepoId: 'example/review',
      localRepoPath: repository,
    },
    candidateBundleUri: `file://${bundlePath}`,
    previousFailureFeedback: [],
  };

  return {
    claimed,
    config: {
      workerId: 'cross-review-worker',
      controlPlaneUrl: 'http://control-plane.test',
      objectStoreRoot: path.join(root, 'objects'),
      workspaceRoot: path.join(root, 'scratch'),
      sandboxImage: 'node:test',
      concurrency: 1,
      leaseSeconds: 60,
      heartbeatSeconds: 3600,
      pollIntervalMs: 1000,
    },
  };
}

function installFetch(claimed: ClaimedPayload): {
  completions: Array<Record<string, unknown>>;
} {
  const completions: Array<Record<string, unknown>> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = String(input);
      const body = typeof init?.body === 'string'
        ? JSON.parse(init.body) as Record<string, unknown>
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
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true }),
      };
    }),
  );
  return { completions };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe('worker cross-review auditor wiring', () => {
  it('passes grounded OpenSpec context to a read-only heterogeneous same-CLI review', async () => {
    const fixture = createCrossReviewFixture();
    const report = {
      verdict: 'approve',
      summary: 'All acceptance criteria are grounded in the candidate diff.',
      findings: [],
      criteriaVerdicts: [
        {
          criterion: 'The service preserves fail-closed verification.',
          status: 'pass',
          evidence: 'src/service.ts:1',
        },
      ],
      antiLazinessChecks: {
        testsAddedOrUpdated: true,
        failOpenRisksFound: false,
        invariantsPreserved: true,
      },
    };
    const provider = new FakeSandboxProvider(JSON.stringify(report));
    const { completions } = installFetch(fixture.claimed);

    const result = await runWorkerOnce({
      config: fixture.config,
      sandboxProvider: provider,
    });

    expect(result).toEqual({
      processed: true,
      nodeKey: 'cross_review',
      status: 'succeeded',
    });
    expect(provider.startInputs).toHaveLength(1);
    const reviewSandbox = provider.startInputs[0]!;
    expect(reviewSandbox.readOnlyWorkspace).toBe(true);
    const prompt = reviewSandbox.command.join('\n');
    expect(prompt).toContain('Independent Spec Auditor Mission (generation g1)');
    expect(prompt).toContain('OpenSpec proposal.md');
    expect(prompt).toContain('OpenSpec tasks.md');
    expect(prompt).toContain('AGENTS.md Engineering Guardrails');
    expect(prompt).toContain('## Canonical Git Diff');
    expect(prompt).toContain('diff --git a/src/service.ts b/src/service.ts');
    expect(reviewSandbox.command).toContain('auto/gpt-5.6-sol');
    expect(completions[0]).toMatchObject({
      status: 'succeeded',
      output: {
        crossModelReview: {
          verdict: 'approve',
          criteriaVerdicts: report.criteriaVerdicts,
        },
        gate: { passed: true },
        logs: 'Spec auditor passed: All acceptance criteria are grounded in the candidate diff.',
      },
    });
  });

  it('forwards offline verification evidence into the Spec Auditor prompt', async () => {
    const fixture = createCrossReviewFixture();
    fixture.claimed.task.input.offlineVerificationSummary = {
      slot: 'verify-verify',
      generation: 1,
      headSha: fixture.claimed.run.headSha,
      diffSha: fixture.claimed.run.diffSha,
      exitCode: 0,
      commands: ['pnpm typecheck', 'pnpm test'],
      toolchainImage: 'node:test',
      antiLaziness: { allowed: true, violations: [] },
      logs: 'offline log tail: pnpm test passed',
    };
    const report = {
      verdict: 'approve',
      summary: 'Offline verification evidence is present and clean.',
      findings: [],
      criteriaVerdicts: [
        {
          criterion: 'The service preserves fail-closed verification.',
          status: 'pass',
          evidence: '## Offline Verification Summary',
        },
      ],
      antiLazinessChecks: {
        testsAddedOrUpdated: true,
        failOpenRisksFound: false,
        invariantsPreserved: true,
      },
    };
    const provider = new FakeSandboxProvider(JSON.stringify(report));
    installFetch(fixture.claimed);

    const result = await runWorkerOnce({
      config: fixture.config,
      sandboxProvider: provider,
    });

    expect(result).toEqual({
      processed: true,
      nodeKey: 'cross_review',
      status: 'succeeded',
    });
    const prompt = provider.startInputs[0]!.command.join('\n');
    const summarySection = prompt
      .split('## Offline Verification Summary')[1]
      ?.split('## Declared Target Paths')[0] ?? '';
    expect(summarySection).toContain('"commands"');
    expect(summarySection).toContain('"pnpm typecheck"');
    expect(summarySection).toContain('"pnpm test"');
    expect(summarySection).toContain('"exitCode": 0');
    expect(summarySection).toContain('offline log tail: pnpm test passed');
    expect(summarySection).not.toContain('NOT PROVIDED');
  });

  it('fails rejected audits with exact criterion and blocker rework feedback', async () => {
    const fixture = createCrossReviewFixture();
    const report = {
      verdict: 'request_changes',
      summary: 'The candidate introduces a fail-open verification path.',
      findings: [
        {
          severity: 'blocker',
          file: 'src/service.ts',
          message: 'Replace the swallowed verification error with fail-closed handling.',
          scopeCreep: false,
        },
      ],
      criteriaVerdicts: [
        {
          criterion: 'The service preserves fail-closed verification.',
          status: 'fail',
          evidence: 'src/service.ts:1',
        },
      ],
      antiLazinessChecks: {
        testsAddedOrUpdated: false,
        failOpenRisksFound: true,
        invariantsPreserved: false,
      },
    };
    const provider = new FakeSandboxProvider(JSON.stringify(report));
    const { completions } = installFetch(fixture.claimed);

    const result = await runWorkerOnce({
      config: fixture.config,
      sandboxProvider: provider,
    });

    expect(result).toEqual({
      processed: true,
      nodeKey: 'cross_review',
      status: 'failed',
    });
    expect(completions[0]).toMatchObject({
      status: 'failed',
      failureCode: 'acceptance_criteria_failed',
      output: {
        crossModelReview: {
          verdict: 'request_changes',
          criteriaVerdicts: report.criteriaVerdicts,
          findings: report.findings,
        },
        gate: {
          passed: false,
          reason: 'acceptance_criteria_failed',
          blockerCount: 1,
        },
      },
    });
    const output = completions[0]?.output as { logs: string };
    expect(output.logs).toContain(
      'The service preserves fail-closed verification.: src/service.ts:1',
    );
    expect(output.logs).toContain(
      'src/service.ts: Replace the swallowed verification error with fail-closed handling.',
    );
    expect(output.logs).toContain('fail-open risks were detected');
    expect(output.logs).toContain('required invariants were not preserved');
  });
});
