import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildAgentMissionPrompt,
  buildGatewaySettings,
  resolveGatewayEndpointForRoute,
  resolveAgentTimeoutSeconds,
  restorePreviousGenerationCandidate,
} from './index.js';

const temporaryDirectories: string[] = [];

function makeTemporaryDirectory(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-restore-test-'));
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
  runGit(repository, ['commit', '--no-gpg-sign', '-m', message]);
  return runGit(repository, ['rev-parse', 'HEAD']);
}

afterEach(() => {
  vi.unstubAllEnvs();
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe('gateway routing', () => {
  const config = {
    workerId: 'gateway-test-worker',
    controlPlaneUrl: 'http://control-plane.test',
    objectStoreRoot: '/tmp/aidevos-gateway-test-objects',
    sandboxImage: 'node:test',
    llmGatewayEndpoint: 'https://gateway.example/base/v1',
    concurrency: 1,
    leaseSeconds: 60,
    heartbeatSeconds: 15,
    pollIntervalMs: 1000,
  };

  it('resolves named OpenAI and Anthropic gateway routes', () => {
    expect(
      resolveGatewayEndpointForRoute(config.llmGatewayEndpoint, 'codex', '/routes/primary/'),
    ).toBe('https://gateway.example/routes/primary/v1');
    expect(
      resolveGatewayEndpointForRoute(config.llmGatewayEndpoint, 'opencode', 'routes/secondary'),
    ).toBe('https://gateway.example/routes/secondary/v1');
    expect(
      resolveGatewayEndpointForRoute(config.llmGatewayEndpoint, 'claude-code', '/routes/anthropic'),
    ).toBe('https://gateway.example/routes/anthropic');
  });

  it('rejects route IDs containing path traversal', () => {
    expect(() =>
      resolveGatewayEndpointForRoute(config.llmGatewayEndpoint, 'codex', '../escape'),
    ).toThrow('INVALID_GATEWAY_ROUTE');
    expect(() =>
      resolveGatewayEndpointForRoute(config.llmGatewayEndpoint, 'codex', 'team/escape'),
    ).toThrow('INVALID_GATEWAY_ROUTE');
    expect(() =>
      resolveGatewayEndpointForRoute(undefined, 'codex', '../escape'),
    ).toThrow('INVALID_GATEWAY_ROUTE');
  });

  it('honors per-task wire API and mounts the configured CA bundle', () => {
    vi.stubEnv('CODEX_WIRE_API', 'chat');
    vi.stubEnv('LLM_GATEWAY_CA_BUNDLE', '/etc/ssl/gateway-ca.pem');

    const settings = buildGatewaySettings(
      config,
      'codex',
      'auto/gpt-6.1-sol',
      'coding-primary',
      'primary',
      'responses',
    );
    expect(settings.gatewayEndpoint).toBe('https://gateway.example/routes/primary/v1');
    expect(settings.wireApi).toBe('responses');
    expect(settings.gatewayEnv).toMatchObject({
      NODE_EXTRA_CA_CERTS: '/etc/ssl/gateway-ca.pem',
      SSL_CERT_FILE: '/etc/ssl/gateway-ca.pem',
      REQUESTS_CA_BUNDLE: '/etc/ssl/gateway-ca.pem',
    });

    const fallback = buildGatewaySettings(
      config,
      'codex',
      'auto/gpt-6.1-sol',
      'coding-primary',
      'primary',
    );
    expect(fallback.wireApi).toBe('chat');
  });

  it('fails closed for the unimplemented acp backend', () => {
    expect(() => buildGatewaySettings(config, 'acp', 'auto/gpt-6.1-sol')).toThrow(
      'UNSUPPORTED_CODER_BACKEND: acp backend is not implemented',
    );
  });
});

describe('resolveAgentTimeoutSeconds', () => {
  it('uses the environment value when it raises the task timeout floor', () => {
    expect(resolveAgentTimeoutSeconds(120, '600')).toBe(600);
    expect(resolveAgentTimeoutSeconds(900, '1500')).toBe(1500);
  });

  it('keeps the longer task timeout when it exceeds the environment value', () => {
    expect(resolveAgentTimeoutSeconds(1200, '600')).toBe(1200);
    expect(resolveAgentTimeoutSeconds(1800, '1500')).toBe(1800);
  });

  it('clamps task and environment timeouts to safe bounds', () => {
    expect(resolveAgentTimeoutSeconds(20, '600')).toBe(600);
    expect(resolveAgentTimeoutSeconds(20, undefined)).toBe(60);
    expect(resolveAgentTimeoutSeconds(5000, '600')).toBe(3600);
    expect(resolveAgentTimeoutSeconds(undefined, '30')).toBe(60);
    expect(resolveAgentTimeoutSeconds(undefined, '7200')).toBe(3600);
    expect(resolveAgentTimeoutSeconds(30, '7200')).toBe(3600);
    expect(resolveAgentTimeoutSeconds(5000, '30')).toBe(3600);
  });

  it('defaults to 900 for absent or invalid environment values', () => {
    expect(resolveAgentTimeoutSeconds(undefined, undefined)).toBe(900);
    expect(resolveAgentTimeoutSeconds(undefined, '')).toBe(900);
    expect(resolveAgentTimeoutSeconds(undefined, 'invalid')).toBe(900);
  });
});
describe('restorePreviousGenerationCandidate', () => {
  it('restores the highest-epoch same-base g1 bundle as g2 working-tree changes', () => {
    const temporaryRoot = makeTemporaryDirectory();
    const repository = path.join(temporaryRoot, 'repository');
    const objectStoreRoot = path.join(temporaryRoot, 'objects');
    const bundlesDir = path.join(objectStoreRoot, 'bundles');
    fs.mkdirSync(repository, { recursive: true });
    fs.mkdirSync(bundlesDir, { recursive: true });
    runGit(repository, ['init']);

    const baseSha = commitFiles(repository, 'base', {
      'README.md': 'base\n',
      'remove-me.txt': 'remove in candidate\n',
    });
    commitFiles(repository, 'low-epoch candidate', {
      'selected.txt': 'low\n',
    });
    runGit(repository, ['bundle', 'create', path.join(bundlesDir, 'run-1-g1-e2.bundle'), 'HEAD']);

    commitFiles(repository, 'highest-epoch candidate', {
      'only-high.txt': 'high only\n',
      'remove-me.txt': null,
      'selected.txt': 'high\n',
    });
    runGit(repository, ['bundle', 'create', path.join(bundlesDir, 'run-1-g1-e10.bundle'), 'HEAD']);
    runGit(repository, ['checkout', '--detach', baseSha]);

    const restored = restorePreviousGenerationCandidate({
      workdir: repository,
      objectStoreRoot,
      runId: 'run-1',
      generation: 2,
      baseSha,
    });

    expect(restored).toBe(true);
    expect(runGit(repository, ['rev-parse', 'HEAD'])).toBe(baseSha);
    expect(fs.readFileSync(path.join(repository, 'selected.txt'), 'utf8')).toBe('high\n');
    expect(fs.readFileSync(path.join(repository, 'only-high.txt'), 'utf8')).toBe('high only\n');
    expect(fs.existsSync(path.join(repository, 'remove-me.txt'))).toBe(false);

    const changedPaths = runGit(repository, ['status', '--porcelain'])
      .split('\n')
      .filter(Boolean)
      .map((line) => line.replace(/^[ MADRCU?!]{1,2}\s+/, ''))
      .sort();
    expect(changedPaths).toEqual(['only-high.txt', 'remove-me.txt', 'selected.txt']);

    const prompt = buildAgentMissionPrompt({
      workdir: repository,
      specChangeKey: '034-worker-incremental-rework-from-previous-generation',
      generation: 2,
      reworkBaseRestored: true,
    });
    expect(prompt).toContain("The previous generation's edits are already restored");
    expect(prompt).toContain('Previous generation changes are restored for incremental repair');
    expect(prompt).toContain('incremental repair');
    expect(prompt).toContain('apply only the minimal fix needed to pass verification');
  });

  it('safely skips restoration when the run has been rebased to a newer baseSha', () => {
    const temporaryRoot = makeTemporaryDirectory();
    const repository = path.join(temporaryRoot, 'repository');
    const objectStoreRoot = path.join(temporaryRoot, 'objects');
    const bundlesDir = path.join(objectStoreRoot, 'bundles');
    fs.mkdirSync(repository, { recursive: true });
    fs.mkdirSync(bundlesDir, { recursive: true });
    runGit(repository, ['init']);

    const previousBaseSha = commitFiles(repository, 'previous base', {
      'README.md': 'previous base\n',
    });
    commitFiles(repository, 'g1 candidate', {
      'candidate-only.txt': 'previous candidate\n',
    });
    runGit(repository, ['bundle', 'create', path.join(bundlesDir, 'run-2-g1-e4.bundle'), 'HEAD']);

    runGit(repository, ['checkout', '--detach', previousBaseSha]);
    const rebasedBaseSha = commitFiles(repository, 'rebased base', {
      'rebased-base.txt': 'new base\n',
    });

    const restored = restorePreviousGenerationCandidate({
      workdir: repository,
      objectStoreRoot,
      runId: 'run-2',
      generation: 2,
      baseSha: rebasedBaseSha,
    });

    expect(restored).toBe(false);
    expect(runGit(repository, ['rev-parse', 'HEAD'])).toBe(rebasedBaseSha);
    expect(runGit(repository, ['status', '--porcelain'])).toBe('');
    expect(fs.existsSync(path.join(repository, 'candidate-only.txt'))).toBe(false);
    expect(fs.readFileSync(path.join(repository, 'rebased-base.txt'), 'utf8')).toBe('new base\n');
  });

  it('safely skips restoration when no previous-generation bundle exists', () => {
    const temporaryRoot = makeTemporaryDirectory();
    const repository = path.join(temporaryRoot, 'repository');
    const objectStoreRoot = path.join(temporaryRoot, 'objects');
    fs.mkdirSync(repository, { recursive: true });
    runGit(repository, ['init']);
    const baseSha = commitFiles(repository, 'base', { 'README.md': 'base\n' });

    expect(
      restorePreviousGenerationCandidate({
        workdir: repository,
        objectStoreRoot,
        runId: 'run-3',
        generation: 2,
        baseSha,
      }),
    ).toBe(false);
    expect(runGit(repository, ['status', '--porcelain'])).toBe('');
  });
});
