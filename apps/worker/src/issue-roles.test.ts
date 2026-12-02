import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  SandboxHandle,
  SandboxProvider,
  SandboxResult,
} from '@aidevos-open/contracts';
import { extractCanonicalGitDiff } from '@aidevos-open/evidence';
import { buildInvestigatePrompt } from '@aidevos-open/issue-intake';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildAuthorSpecMissionPrompt,
  executeLintSpecVerification,
  parseTriageReportOutput,
  runWorkerOnce,
  type ClaimedPayload,
  type WorkerRuntimeConfig,
} from './index.js';

const temporaryDirectories: string[] = [];
const changeKey = 'fix-parser-depth';

interface CandidateFixture {
  root: string;
  baseSha: string;
  headSha: string;
  proposalMarkdown: string;
  rawIssueBody: string;
}

interface CandidateFixtureOptions {
  proposalMarkdown?: string;
  designMarkdown?: string;
  tasksMarkdown?: string;
  specMarkdown?: string;
  rawIssueBody?: string;
}

type HydrateInput = Parameters<SandboxProvider['hydrate']>[0];
type StartInput = Parameters<SandboxProvider['start']>[0];

class FakeSandboxProvider implements SandboxProvider {
  readonly name = 'docker' as const;
  readonly hydrateInputs: HydrateInput[] = [];
  readonly startInputs: StartInput[] = [];

  constructor(
    private readonly options: {
      result: SandboxResult;
      onHydrate?: (input: HydrateInput) => void;
      onStart?: (input: StartInput) => void;
    },
  ) {}

  async hydrate(input: HydrateInput): Promise<{ digest: string; uri: string }> {
    this.hydrateInputs.push(input);
    this.options.onHydrate?.(input);
    return input.source;
  }

  async start(input: StartInput): Promise<SandboxHandle> {
    this.startInputs.push(input);
    this.options.onStart?.(input);
    return {
      sandboxId: `sandbox-${this.startInputs.length}`,
      provider: this.name,
      attemptKey: `${input.attempt.orgId}:${input.attempt.runId}:${input.attempt.taskId}`,
      startedAt: new Date().toISOString(),
    };
  }

  async observe(): Promise<SandboxResult> {
    return this.options.result;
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

function treeMode(rootDir: string): number {
  return Number(fs.statSync(rootDir, { bigint: true }).mode & 0o777n);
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
  runGit(repository, ['commit', '--no-gpg-sign', '-m', message]);
  return runGit(repository, ['rev-parse', 'HEAD']);
}

function rawDiffRecord(filePath: string, mode = '100644'): string {
  return `:${mode} ${mode} 0000000 0000000 M\0${filePath}\0`;
}

function createCandidateFixture(options: CandidateFixtureOptions = {}): CandidateFixture {
  const root = makeTemporaryDirectory('aidevos-issue-role-');
  runGit(root, ['init']);
  const baseSha = commitFiles(root, 'base', {
    'package.json': '{}\n',
    'src/parser.ts': 'export function parseNested(value: unknown): unknown {\n  return value;\n}\n',
  });

  const proposalMarkdown = options.proposalMarkdown ?? [
    '# Proposal: Stop recursive descent on malformed nested input',
    '',
    '## Root Cause',
    'The recursive descent implementation has no bounded depth check for nested expressions.',
    '',
    '## Target Paths',
    '- `src/parser.ts`',
    '',
    '## Acceptance Criteria',
    '- Bounded depth validation rejects malformed nested input deterministically.',
    '',
    '## Verification Commands',
    '- `pnpm test`',
    '',
  ].join('\n');
  const designMarkdown = options.designMarkdown ?? [
    '# Design: Bounded parser recursion',
    '',
    '## Boundaries',
    '- Add deterministic depth accounting before descending into nested nodes.',
    '- Preserve the parser behavior at `src/parser.ts:1`.',
    '',
  ].join('\n');
  const tasksMarkdown = options.tasksMarkdown ?? [
    '# Tasks: fix-parser-depth',
    '',
    '- [ ] Implement bounded recursion in `src/parser.ts`.',
    '- [ ] Verify with `pnpm test`.',
    '',
  ].join('\n');
  const specMarkdown = options.specMarkdown ?? [
    '# Spec: Bounded parser recursion',
    '',
    '### Scenario: malformed deep input is rejected',
    '- WHEN nested input exceeds the supported depth',
    '- THEN parsing fails with the deterministic depth error',
    '',
  ].join('\n');
  const rawIssueBody = options.rawIssueBody ??
    'Users report that the service keeps consuming memory on deeply nested malformed payload structures.';

  const headSha = commitFiles(root, 'author candidate', {
    [`openspec/changes/${changeKey}/.openspec.yaml`]:
      'schema: spec-driven\nsource_issue: "42"\n',
    [`openspec/changes/${changeKey}/proposal.md`]: proposalMarkdown,
    [`openspec/changes/${changeKey}/design.md`]: designMarkdown,
    [`openspec/changes/${changeKey}/tasks.md`]: tasksMarkdown,
    [`openspec/changes/${changeKey}/specs/parser-depth/spec.md`]: specMarkdown,
  });

  return {
    root,
    baseSha,
    headSha,
    proposalMarkdown,
    rawIssueBody,
  };
}

function workerConfig(root: string): WorkerRuntimeConfig {
  return {
    workerId: 'worker-role-test',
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

function installFetch(
  claimed: ClaimedPayload,
): {
  completions: Array<Record<string, unknown>>;
  completionBodies: string[];
  logStages: string[];
} {
  const completions: Array<Record<string, unknown>> = [];
  const completionBodies: string[] = [];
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
        completionBodies.push(serializedBody);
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
  return { completions, completionBodies, logStages };
}

function createSimpleRepository(): { root: string; baseSha: string } {
  const root = makeTemporaryDirectory('aidevos-worker-repo-');
  runGit(root, ['init']);
  const baseSha = commitFiles(root, 'base', {
    'README.md': 'base\n',
  });
  return { root, baseSha };
}

afterEach(() => {
  vi.unstubAllGlobals();
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe('parseTriageReportOutput', () => {
  it('parses raw JSON and fenced JSON Triage Reports', () => {
    const report = {
      baseSha: 'abc123',
      classification: 'bug',
      confidence: 'HIGH',
      summary: 'Bounded parser behavior is missing.',
      citations: [{ path: 'src/parser.ts', line: 1 }],
    };

    expect(parseTriageReportOutput(JSON.stringify(report))).toEqual(report);
    expect(parseTriageReportOutput(`\`\`\`json\n${JSON.stringify(report)}\n\`\`\``)).toEqual(report);
    expect(parseTriageReportOutput(JSON.stringify(report), 'abc123')).toEqual(report);
  });

  it('extracts a TriageReport from realistic codex exec stdout', () => {
    const report = {
      baseSha: 'abc123',
      classification: 'bug',
      confidence: 'HIGH',
      summary: 'The parser drops quoted values.',
      citations: [{ path: 'src/parser.ts', line: 17 }],
      clarifyingQuestions: [],
    };
    const stdout = [
      'OpenAI Codex v0.172.0',
      'codex exec --sandbox read-only',
      '--- echoed prompt ---',
      'Return a TriageReport in a fenced JSON block.',
      '--- assistant ---',
      'The evidence supports a bounded parser bug.',
      '```json',
      JSON.stringify(report),
      '```',
      'tokens used 1234',
    ].join('\n');

    expect(parseTriageReportOutput(stdout, 'abc123')).toEqual(report);
  });

  it('fails closed when echoed investigate prompt has no final report', () => {
    const prompt = buildInvestigatePrompt({
      issueNumber: '42',
      title: 'Parser drops quoted values',
      baseSha: 'abc123',
    });
    const stdout = `${prompt}\nNo final TriageReport was produced.`;

    expect(() => parseTriageReportOutput(stdout, 'abc123')).toThrow(
      /baseSha <40-hex-base-sha> does not match abc123/,
    );
  });

  it('extracts an unfenced balanced JSON object while ignoring braces in strings', () => {
    const report = {
      baseSha: 'abc123',
      classification: 'docs',
      confidence: 'MEDIUM',
      summary: 'CLI banner contains "}"; parser must not split the object.',
      citations: ['docs/parser.md:12'],
      clarifyingQuestions: ['Which output format should be documented?'],
    };
    const stdout = [
      'claude v2.0 tool trace',
      'codex { banner metadata }',
      `assistant result ${JSON.stringify(report)} tokens used 987`,
    ].join('\n');

    expect(parseTriageReportOutput(stdout, 'abc123')).toEqual(report);
  });

  it('selects the last valid TriageReport from multiple fenced blocks', () => {
    const firstReport = {
      baseSha: 'abc123',
      classification: 'question',
      confidence: 'LOW',
      summary: 'Earlier example report.',
    };
    const finalReport = {
      baseSha: 'abc123',
      classification: 'bug',
      confidence: 'HIGH',
      summary: 'Final evidence-grounded report.',
      citations: ['src/parser.ts:17'],
      clarifyingQuestions: [],
    };
    const stdout = [
      'example from the prompt:',
      '```json',
      JSON.stringify(firstReport),
      '```',
      'assistant final response:',
      '```json',
      JSON.stringify(finalReport),
      '```',
      'opencode footer',
    ].join('\n');

    expect(parseTriageReportOutput(stdout)).toEqual(finalReport);
  });

  it('fails closed on malformed, incomplete, or wrong-base output', () => {
    expect(() => parseTriageReportOutput('')).toThrow(/output is empty/);
    expect(() => parseTriageReportOutput('not json')).toThrow(/not valid JSON/);
    expect(() => parseTriageReportOutput('{"classification":"bug"}')).toThrow(/baseSha/);
    expect(() =>
      parseTriageReportOutput(
        JSON.stringify({
          baseSha: 'abc123',
          classification: 'maybe',
          confidence: 'HIGH',
        }),
      ),
    ).toThrow(/classification/);
    expect(() =>
      parseTriageReportOutput(
        JSON.stringify({
          baseSha: 'abc123',
          classification: 'bug',
          confidence: 'MAYBE',
        }),
      ),
    ).toThrow(/confidence/);
    expect(() =>
      parseTriageReportOutput(
        JSON.stringify({
          baseSha: 'other',
          classification: 'bug',
          confidence: 'HIGH',
        }),
        'abc123',
      ),
    ).toThrow(/does not match/);
  });
});

describe('executeLintSpecVerification', () => {
  it('passes a clean grounded bugfix candidate across all six gates', async () => {
    const fixture = createCandidateFixture();
    const report = await executeLintSpecVerification({
      repoRoot: fixture.root,
      reservedChangeKey: changeKey,
      baseSha: fixture.baseSha,
      headSha: fixture.headSha,
      rawIssueBody: fixture.rawIssueBody,
      profile: 'bugfix',
      verificationCommands: ['pnpm test'],
      allowedVerificationCommandPrefixes: ['pnpm test'],
      existingChangeKeys: [],
    });

    expect(report.passed).toBe(true);
    expect(report.exitCode).toBe(0);
    expect(report.gates).toHaveLength(6);
    expect(report.gates.every((gate) => gate.passed)).toBe(true);
  });

  it('fails closed on out-of-scope edits and forbidden file modes', async () => {
    const fixture = createCandidateFixture();
    const baseline = await executeLintSpecVerification({
      repoRoot: fixture.root,
      reservedChangeKey: changeKey,
      baseSha: fixture.baseSha,
      headSha: fixture.headSha,
      rawIssueBody: fixture.rawIssueBody,
      profile: 'bugfix',
      verificationCommands: ['pnpm test'],
      allowedVerificationCommandPrefixes: ['pnpm test'],
      existingChangeKeys: [],
    });

    const outsideScope = await executeLintSpecVerification({
      repoRoot: fixture.root,
      reservedChangeKey: changeKey,
      baseSha: fixture.baseSha,
      headSha: fixture.headSha,
      rawIssueBody: fixture.rawIssueBody,
      profile: 'bugfix',
      verificationCommands: ['pnpm test'],
      allowedVerificationCommandPrefixes: ['pnpm test'],
      existingChangeKeys: [],
      rawDiffZ: baseline.rawDiffZ + rawDiffRecord('src/parser.ts'),
    });
    const symlink = await executeLintSpecVerification({
      repoRoot: fixture.root,
      reservedChangeKey: changeKey,
      baseSha: fixture.baseSha,
      headSha: fixture.headSha,
      rawIssueBody: fixture.rawIssueBody,
      profile: 'bugfix',
      verificationCommands: ['pnpm test'],
      allowedVerificationCommandPrefixes: ['pnpm test'],
      existingChangeKeys: [],
      rawDiffZ: rawDiffRecord(
        `openspec/changes/${changeKey}/proposal.md`,
        '120000',
      ),
    });
    const executable = await executeLintSpecVerification({
      repoRoot: fixture.root,
      reservedChangeKey: changeKey,
      baseSha: fixture.baseSha,
      headSha: fixture.headSha,
      rawIssueBody: fixture.rawIssueBody,
      profile: 'bugfix',
      verificationCommands: ['pnpm test'],
      allowedVerificationCommandPrefixes: ['pnpm test'],
      existingChangeKeys: [],
      rawDiffZ: rawDiffRecord(
        `openspec/changes/${changeKey}/proposal.md`,
        '100755',
      ),
    });

    expect(outsideScope.passed).toBe(false);
    expect(outsideScope.exitCode).toBe(1);
    expect(outsideScope.violations).toContainEqual(
      expect.objectContaining({ code: 'OUT_OF_SPEC_CHANGE_SCOPE' }),
    );
    expect(symlink.violations).toContainEqual(
      expect.objectContaining({ code: 'FORBIDDEN_FILE_MODE' }),
    );
    expect(executable.violations).toContainEqual(
      expect.objectContaining({ code: 'FORBIDDEN_FILE_MODE' }),
    );
  });

  it('fails closed on grounding, scenario, blast-radius, parrot, and command violations', async () => {
    const fixture = createCandidateFixture();
    const baseInput = {
      repoRoot: fixture.root,
      reservedChangeKey: changeKey,
      baseSha: fixture.baseSha,
      headSha: fixture.headSha,
      rawIssueBody: fixture.rawIssueBody,
      profile: 'bugfix' as const,
      verificationCommands: ['pnpm test'],
      allowedVerificationCommandPrefixes: ['pnpm test'],
      existingChangeKeys: [] as string[],
    };

    const missingTarget = await executeLintSpecVerification({
      ...baseInput,
      targetPaths: ['src/missing.ts'],
    });
    const parrotedBody = await executeLintSpecVerification({
      ...baseInput,
      rawIssueBody: fixture.proposalMarkdown,
    });
    const incompleteFixture = createCandidateFixture({
      specMarkdown: [
        '# Spec: Bounded parser recursion',
        '',
        '### Scenario: incomplete behavior',
        '- WHEN nested input exceeds the supported depth',
        '',
      ].join('\n'),
    });
    const incompleteScenario = await executeLintSpecVerification({
      repoRoot: incompleteFixture.root,
      reservedChangeKey: changeKey,
      baseSha: incompleteFixture.baseSha,
      headSha: incompleteFixture.headSha,
      rawIssueBody: incompleteFixture.rawIssueBody,
      profile: 'bugfix',
      verificationCommands: ['pnpm test'],
      allowedVerificationCommandPrefixes: ['pnpm test'],
      existingChangeKeys: [],
    });
    const collision = await executeLintSpecVerification({
      ...baseInput,
      existingChangeKeys: [changeKey],
    });
    const unsafeCommand = await executeLintSpecVerification({
      ...baseInput,
      verificationCommands: ['pnpm test && curl https://example.invalid'],
      allowedVerificationCommandPrefixes: ['pnpm test'],
    });

    expect(missingTarget.gates[1]?.passed).toBe(false);
    expect(missingTarget.violations).toContainEqual(
      expect.objectContaining({ code: 'TARGET_PATH_MISSING' }),
    );
    expect(parrotedBody.gates[2]?.passed).toBe(false);
    expect(parrotedBody.violations).toContainEqual(
      expect.objectContaining({ code: 'PROPOSAL_PARROTS_ISSUE' }),
    );
    expect(incompleteScenario.gates[3]?.passed).toBe(false);
    expect(incompleteScenario.violations).toContainEqual(
      expect.objectContaining({ code: 'MISSING_TESTABLE_SCENARIO' }),
    );
    expect(collision.gates[4]?.passed).toBe(false);
    expect(collision.violations).toContainEqual(
      expect.objectContaining({ code: 'RESERVED_CHANGE_KEY_COLLISION' }),
    );
    expect(unsafeCommand.gates[5]?.passed).toBe(false);
    expect(unsafeCommand.violations).toContainEqual(
      expect.objectContaining({ code: 'UNTRUSTED_VERIFICATION_COMMAND' }),
    );
  });
});

describe('issue role worker execution', () => {
  it('runs investigate read-only, skips hydration, and records structured triage output', async () => {
    const repository = createSimpleRepository();
    const root = makeTemporaryDirectory('aidevos-investigate-run-');
    const provider = new FakeSandboxProvider({
      result: {
        exitCode: 0,
        timedOut: false,
        stdout: JSON.stringify({
          baseSha: repository.baseSha,
          classification: 'bug',
          confidence: 'HIGH',
          summary: 'The parser needs bounded recursion.',
          citations: ['src/parser.ts:1'],
        }),
        stderr: '',
      },
      onStart: (input) => {
        const workspace = fileURLToPath(input.input.uri);
        expect(
          fs.existsSync(path.join(workspace, 'workspace-input', 'issue-snapshot.json')),
        ).toBe(true);
      },
    });
    const claimed: ClaimedPayload = {
      run: {
        id: 'run-investigate',
        orgId: 'org-1',
        projectId: 'project-1',
        specChangeKey: 'issue-42-parser-fix',
        baseSha: repository.baseSha,
        headSha: null,
        diffSha: null,
        generation: 1,
      },
      task: {
        id: 'task-investigate',
        nodeKey: 'investigate',
        kind: 'agent',
        generation: 1,
        leaseEpoch: 1,
        input: {
          backend: 'demo',
          role: 'investigate',
          readOnly: true,
          issueSnapshot: {
            issueNumber: '42',
            title: 'Parser recursion',
            body: 'Malformed nested input consumes too much memory.',
          },
        },
      },
      project: {
        id: 'project-1',
        localRepoPath: repository.root,
      },
      candidateBundleUri: null,
      previousFailureFeedback: [],
    };
    const { completions, logStages } = installFetch(claimed);

    const result = await runWorkerOnce({
      config: workerConfig(root),
      sandboxProvider: provider,
    });

    expect(result).toEqual({
      processed: true,
      nodeKey: 'investigate',
      status: 'succeeded',
    });
    expect(provider.hydrateInputs).toHaveLength(0);
    expect(logStages).toContain('hydrate_skipped');
    expect(provider.startInputs[0]).toMatchObject({
      network: 'gateway-only',
      readOnlyWorkspace: true,
    });
    expect(completions[0]).toMatchObject({
      status: 'succeeded',
      headSha: repository.baseSha,
      output: {
        triageReport: {
          classification: 'bug',
          confidence: 'HIGH',
        },
        changedFiles: [],
        readOnlyWorkspace: true,
      },
    });
  });

  it('restores g1 authoring work, skips hydration, and enforces the reserved path lock', async () => {
    const repository = createSimpleRepository();
    const root = makeTemporaryDirectory('aidevos-author-run-');
    const objectStoreRoot = path.join(root, 'objects');
    const bundlesDirectory = path.join(objectStoreRoot, 'bundles');
    fs.mkdirSync(bundlesDirectory, { recursive: true });

    commitFiles(repository.root, 'g1 candidate', {
      [`openspec/changes/${changeKey}/g1.md`]: 'g1 restored\n',
    });
    runGit(repository.root, [
      'bundle',
      'create',
      path.join(bundlesDirectory, 'run-author-g1-e7.bundle'),
      'HEAD',
    ]);
    runGit(repository.root, ['reset', '--hard', repository.baseSha]);

    const provider = new FakeSandboxProvider({
      result: { exitCode: 0, timedOut: false, stdout: '', stderr: '' },
      onStart: (input) => {
        const workspace = fileURLToPath(input.input.uri);
        expect(
          fs.readFileSync(path.join(workspace, 'openspec', 'changes', changeKey, 'g1.md'), 'utf8'),
        ).toBe('g1 restored\n');
        fs.writeFileSync(
          path.join(workspace, 'openspec', 'changes', changeKey, 'g2.md'),
          'g2 repair\n',
        );
      },
    });
    const claimed: ClaimedPayload = {
      run: {
        id: 'run-author',
        orgId: 'org-1',
        projectId: 'project-1',
        specChangeKey: changeKey,
        baseSha: repository.baseSha,
        headSha: null,
        diffSha: null,
        generation: 2,
      },
      task: {
        id: 'task-author',
        nodeKey: 'author_spec',
        kind: 'agent',
        generation: 2,
        leaseEpoch: 2,
        input: {
          backend: 'demo',
          role: 'author_spec',
        },
      },
      project: {
        id: 'project-1',
        localRepoPath: repository.root,
      },
      candidateBundleUri: null,
      previousFailureFeedback: [
        {
          generation: 1,
          kind: 'verification',
          slot: 'verify-verify_spec',
          failureCode: 'spec_slop_gate_failed:4',
          exitCode: 1,
          logs: '{"gates":[{"gate":4,"passed":false}]}',
        },
      ],
    };
    const { completions, logStages } = installFetch(claimed);

    const result = await runWorkerOnce({
      config: {
        ...workerConfig(root),
        objectStoreRoot,
      },
      sandboxProvider: provider,
    });

    expect(result.status).toBe('succeeded');
    expect(provider.hydrateInputs).toHaveLength(0);
    expect(logStages).toContain('hydrate_skipped');
    expect(completions[0]).toMatchObject({
      status: 'succeeded',
      output: {
        role: 'author_spec',
      },
    });
    expect(completions[0]?.headSha).not.toBe(repository.baseSha);
    expect(
      fs.existsSync(path.join(objectStoreRoot, 'bundles', 'run-author-g2-e2.bundle')),
    ).toBe(true);
  });

  it.each([
    { role: 'investigate' as const, nodeKey: 'investigate' },
    { role: 'author_spec' as const, nodeKey: 'author_spec' },
  ])(
    'hydrates $role writable, then applies the final tree mode before start',
    async ({ role, nodeKey }) => {
      const repository = createSimpleRepository();
      const root = makeTemporaryDirectory(`aidevos-${role}-hydrate-`);
      let workdir = '';
      let hydratedWorkdirMode = 0;
      let hydratedProbeMode = 0;
      let startedProbeMode = 0;
      let hydratedAuthorProbeMode = 0;
      let startedAuthorProbeMode = 0;
      const provider = new FakeSandboxProvider({
        result:
          role === 'investigate'
            ? {
                exitCode: 0,
                timedOut: false,
                stdout: JSON.stringify({
                  baseSha: repository.baseSha,
                  classification: 'bug',
                  confidence: 'HIGH',
                  summary: 'The parser needs bounded recursion.',
                  citations: ['src/parser.ts:1'],
                }),
                stderr: '',
              }
            : { exitCode: 0, timedOut: false, stdout: '', stderr: '' },
        onHydrate: (input) => {
          workdir = fileURLToPath(input.source.uri);
          hydratedWorkdirMode = treeMode(workdir);
          const permissionProbe = path.join(workdir, 'permission-probe');
          fs.writeFileSync(permissionProbe, '');
          fs.chmodSync(permissionProbe, 0o000);
          hydratedProbeMode = fs.statSync(permissionProbe).mode & 0o777;
          if (role === 'author_spec') {
            const authorProbe = path.join(
              workdir,
              'openspec',
              'changes',
              changeKey,
              'author-permission-probe',
            );
            fs.writeFileSync(authorProbe, '');
            fs.chmodSync(authorProbe, 0o000);
            hydratedAuthorProbeMode = fs.statSync(authorProbe).mode & 0o777;
          }
        },
        onStart: (input) => {
          expect(fileURLToPath(input.input.uri)).toBe(workdir);
          if (role === 'author_spec') {
            const authorSpecDirectory = path.join(
              workdir,
              'openspec',
              'changes',
              changeKey,
            );
            const authorProbe = path.join(
              authorSpecDirectory,
              'author-permission-probe',
            );
            startedAuthorProbeMode = fs.statSync(authorProbe).mode & 0o777;
            fs.rmSync(authorProbe, { force: true });
            fs.writeFileSync(path.join(authorSpecDirectory, 'candidate.md'), 'authored\n');
          }
          const permissionProbe = path.join(workdir, 'permission-probe');
          startedProbeMode = fs.statSync(permissionProbe).mode & 0o777;
          fs.rmSync(permissionProbe, { force: true });
        },
      });
      const claimed: ClaimedPayload = {
        run: {
          id: `run-${role}-hydrate`,
          orgId: 'org-1',
          projectId: 'project-1',
          specChangeKey: changeKey,
          baseSha: repository.baseSha,
          headSha: null,
          diffSha: null,
          generation: 1,
        },
        task: {
          id: `task-${role}-hydrate`,
          nodeKey,
          kind: 'agent',
          generation: 1,
          leaseEpoch: 1,
          input: {
            backend: 'demo',
            role,
            skipHydrate: false,
            ...(role === 'investigate'
              ? {
                  readOnly: true,
                  issueSnapshot: {
                    issueNumber: '42',
                    title: 'Parser recursion',
                    body: 'Malformed nested input consumes too much memory.',
                  },
                }
              : {}),
          },
        },
        project: {
          id: 'project-1',
          localRepoPath: repository.root,
        },
        candidateBundleUri: null,
        previousFailureFeedback: [],
      };
      const { logStages } = installFetch(claimed);

      const result = await runWorkerOnce({
        config: workerConfig(root),
        sandboxProvider: provider,
      });

      expect(result).toEqual({
        processed: true,
        nodeKey,
        status: 'succeeded',
      });
      expect(provider.hydrateInputs).toHaveLength(1);
      expect(logStages).toContain('hydrate_started');
      expect(hydratedWorkdirMode & 0o022).not.toBe(0);
      expect(hydratedProbeMode).toBe(0);
      expect(startedProbeMode).toBe(0o444);

      if (role === 'author_spec') {
        expect(hydratedAuthorProbeMode).toBe(0);
        expect(startedAuthorProbeMode).toBe(0o666);
      }
    },
  );

  it('runs lint_spec offline read-only and always skips hydration', async () => {
    const fixture = createCandidateFixture();
    const root = makeTemporaryDirectory('aidevos-lint-run-');
    const bundlePath = path.join(root, 'candidate.bundle');
    runGit(fixture.root, ['bundle', 'create', bundlePath, 'HEAD']);
    const diff = extractCanonicalGitDiff({
      workdir: fixture.root,
      baseSha: fixture.baseSha,
      headSha: fixture.headSha,
    });
    const provider = new FakeSandboxProvider({
      result: { exitCode: 0, timedOut: false, stdout: '', stderr: '' },
    });
    const claimed: ClaimedPayload = {
      run: {
        id: 'run-lint',
        orgId: 'org-1',
        projectId: 'project-1',
        specChangeKey: changeKey,
        baseSha: fixture.baseSha,
        headSha: fixture.headSha,
        diffSha: diff.diffSha,
        generation: 1,
      },
      task: {
        id: 'task-lint',
        nodeKey: 'verify_spec',
        kind: 'script',
        generation: 1,
        leaseEpoch: 1,
        input: {
          role: 'lint_spec',
          skipHydrate: false,
          commands: ['pnpm test'],
          allowedVerificationCommandPrefixes: ['pnpm test'],
          rawIssueBody: fixture.rawIssueBody,
          profile: 'bugfix',
        },
      },
      project: {
        id: 'project-1',
        localRepoPath: fixture.root,
      },
      candidateBundleUri: `file://${bundlePath}`,
      previousFailureFeedback: [],
    };
    const { completions, completionBodies } = installFetch(claimed);

    const result = await runWorkerOnce({
      config: workerConfig(root),
      sandboxProvider: provider,
    });

    expect(result).toEqual({
      processed: true,
      nodeKey: 'verify_spec',
      status: 'succeeded',
    });
    expect(provider.hydrateInputs).toHaveLength(0);
    expect(provider.startInputs[0]).toMatchObject({
      network: 'none',
      readOnlyWorkspace: true,
    });
    expect(completions[0]).toMatchObject({
      status: 'succeeded',
      exitCode: 0,
      headSha: fixture.headSha,
      diffSha: diff.diffSha,
      output: {
        lintSpec: {
          passed: true,
          exitCode: 0,
        },
      },
    });
    const output = completions[0]?.output as Record<string, unknown>;
    const lintSpec = output.lintSpec as Record<string, unknown>;
    const logs = String(output.logs);
    expect(lintSpec).toEqual({
      passed: true,
      exitCode: 0,
      gates: output.gates,
      violations: output.violations,
    });
    expect(JSON.parse(logs)).toEqual(lintSpec);
    for (const serializedPayload of [
      JSON.stringify(lintSpec),
      logs,
      completionBodies[0]!,
    ]) {
      expect(serializedPayload).not.toContain('\0');
      expect(serializedPayload).not.toContain('\\u0000');
    }
  });
});

describe('buildAuthorSpecMissionPrompt', () => {
  it('includes upstream triage, exact failure feedback, and g1-to-g2 restoration', () => {
    const prompt = buildAuthorSpecMissionPrompt({
      workdir: '/workspace',
      generation: 2,
      baseSha: 'abc123',
      reservedChangeKey: changeKey,
      upstreamInvestigateOutput: {
        baseSha: 'abc123',
        classification: 'bug',
        confidence: 'HIGH',
        summary: 'Missing bounded depth handling.',
      },
      previousFailureFeedback: [
        {
          generation: 1,
          kind: 'verification',
          slot: 'verify-verify_spec',
          failureCode: 'spec_slop_gate_failed:4',
          exitCode: 1,
          logs: 'MISSING_TESTABLE_SCENARIO',
        },
      ],
      reworkBaseRestored: true,
    });

    expect(prompt).toContain('OpenSpec Authoring Mission Brief');
    expect(prompt).toContain('Upstream Investigate Output');
    expect(prompt).toContain('Missing bounded depth handling.');
    expect(prompt).toContain('MUST FIX IN g2');
    expect(prompt).toContain('MISSING_TESTABLE_SCENARIO');
    expect(prompt).toContain('Previous generation changes are restored for incremental repair');
    expect(prompt).toContain(`openspec/changes/${changeKey}/**`);
  });
});
