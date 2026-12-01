import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SandboxProvider } from '@aidevos-open/contracts';
import { extractCanonicalGitDiff } from '@aidevos-open/evidence';
import { DEFAULT_HEARTBEAT_SECONDS, DEFAULT_LEASE_SECONDS } from '@aidevos-open/orchestration';
import { DockerSandboxProvider, evaluateDiffPolicy, reapOrphanSandboxes } from '@aidevos-open/sandbox';
import { exportCleanCandidateBundle } from './git-mirror.js';

export interface WorkerRuntimeConfig {
  workerId: string;
  controlPlaneUrl: string;
  objectStoreRoot: string;
  sandboxImage: string;
  concurrency: number;
  leaseSeconds: number;
  heartbeatSeconds: number;
  pollIntervalMs: number;
}

export interface ClaimedPayload {
  run: {
    id: string;
    orgId: string;
    projectId: string;
    specChangeKey: string;
    baseSha: string;
    headSha: string | null;
    diffSha: string | null;
    generation: number;
  };
  task: {
    id: string;
    nodeKey: string;
    kind: 'agent' | 'script' | 'human_gate' | 'system';
    generation: number;
    leaseEpoch: number;
    input: {
      commands?: string[];
      immutablePaths?: string[];
      allowedWriteGlobs?: string[];
      timeoutSeconds?: number;
    };
  };
  project: {
    id: string;
    localRepoPath?: string;
  } | null;
  candidateBundleUri: string | null;
}

export type AgentImplementationHook = (ctx: {
  workdir: string;
  specChangeKey: string;
  baseSha: string;
}) => Promise<void>;

export function loadWorkerConfig(): WorkerRuntimeConfig {
  return {
    workerId: process.env.WORKER_ID ?? `worker-${process.pid}`,
    controlPlaneUrl: process.env.CONTROL_PLANE_URL ?? 'http://127.0.0.1:4100',
    objectStoreRoot: path.resolve(process.env.OBJECT_STORE_ROOT ?? './.local-objects'),
    sandboxImage: process.env.SANDBOX_IMAGE ?? 'node:24-alpine',
    concurrency: Number(process.env.WORKER_CONCURRENCY ?? 2),
    leaseSeconds: DEFAULT_LEASE_SECONDS,
    heartbeatSeconds: DEFAULT_HEARTBEAT_SECONDS,
    pollIntervalMs: Number(process.env.WORKER_POLL_MS ?? 2500),
  };
}

function runGit(cwd: string, args: string[]): string {
  return execFileSync(
    'git',
    ['-c', 'core.hooksPath=/dev/null', '-c', 'user.name=aidevos-open', '-c', 'user.email=bot@aidevos-open.local', ...args],
    { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  ).trim();
}

export async function runWorkerOnce(options: {
  config: WorkerRuntimeConfig;
  sandboxProvider: SandboxProvider;
  agentHandler?: AgentImplementationHook;
}): Promise<{ processed: boolean; nodeKey?: string; status?: 'succeeded' | 'failed' }> {
  const { config, sandboxProvider } = options;

  const claimRes = await fetch(`${config.controlPlaneUrl}/api/v1/worker/claim`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      workerId: config.workerId,
      leaseSeconds: config.leaseSeconds,
    }),
  });
  if (!claimRes.ok) return { processed: false };

  const { claimed } = (await claimRes.json()) as { claimed: ClaimedPayload | null };
  if (!claimed) return { processed: false };

  const { run, task, project, candidateBundleUri } = claimed;

  const sendHeartbeat = async () => {
    await fetch(`${config.controlPlaneUrl}/api/v1/worker/heartbeat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        orgId: run.orgId,
        runId: run.id,
        taskId: task.id,
        generation: task.generation,
        leaseEpoch: task.leaseEpoch,
        leaseOwner: config.workerId,
        leaseSeconds: config.leaseSeconds,
      }),
    }).catch(() => undefined);
  };

  await sendHeartbeat();
  const hbTimer = setInterval(() => void sendHeartbeat(), config.heartbeatSeconds * 1000);
  const scratchDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-worker-'));

  try {
    if (task.kind === 'agent') {
      const sourceRepo = project?.localRepoPath;
      if (!sourceRepo || !fs.existsSync(sourceRepo)) {
        throw new Error('Project localRepoPath missing for worker checkout');
      }

      const workdir = path.join(scratchDir, 'worktree');
      execFileSync('git', ['clone', '--no-hardlinks', sourceRepo, workdir], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      runGit(workdir, ['checkout', '--detach', run.baseSha]);

      if (options.agentHandler) {
        await options.agentHandler({
          workdir,
          specChangeKey: run.specChangeKey,
          baseSha: run.baseSha,
        });
      }

      const dirty = runGit(workdir, ['status', '--porcelain']);
      if (dirty.length > 0) {
        runGit(workdir, ['add', '-A']);
        runGit(workdir, ['commit', '--no-gpg-sign', '-m', `feat(${run.specChangeKey}): implement OpenSpec`]);
      }

      const bundlePath = path.join(
        config.objectStoreRoot,
        'bundles',
        `${run.id}-g${run.generation}.bundle`,
      );
      const bundle = exportCleanCandidateBundle({
        workdir,
        baseSha: run.baseSha,
        outputBundlePath: bundlePath,
      });
      const diff = extractCanonicalGitDiff({
        workdir,
        baseSha: run.baseSha,
        headSha: bundle.headSha,
      });

      await fetch(`${config.controlPlaneUrl}/api/v1/worker/complete`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          orgId: run.orgId,
          runId: run.id,
          taskId: task.id,
          generation: task.generation,
          leaseEpoch: task.leaseEpoch,
          leaseOwner: config.workerId,
          status: 'succeeded',
          headSha: bundle.headSha,
          diffSha: diff.diffSha,
          unifiedDiff: diff.unifiedDiff,
          bundleDigest: bundle.bundleDigest,
          bundleUri: `file://${bundle.bundlePath}`,
          output: { changedFiles: bundle.changedFiles },
        }),
      });

      return { processed: true, nodeKey: task.nodeKey, status: 'succeeded' };
    }

    if (task.kind === 'script') {
      if (!candidateBundleUri || !candidateBundleUri.startsWith('file://') || !run.headSha) {
        throw new Error('Missing candidate bundle URI or headSha for verification');
      }
      const bundlePath = path.resolve(candidateBundleUri.slice('file://'.length));
      const verifyDir = path.join(scratchDir, 'verify');
      execFileSync('git', ['-c', 'core.hooksPath=/dev/null', 'clone', bundlePath, verifyDir], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      runGit(verifyDir, ['checkout', '--detach', run.headSha]);

      // Anti-Reward-Hacking Diff Policy check BEFORE running tests
      const changedFiles = runGit(verifyDir, ['diff', '--name-only', `${run.baseSha}..${run.headSha}`])
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean);

      const policy = evaluateDiffPolicy({
        changedFiles,
        immutablePaths: task.input.immutablePaths,
        allowedWriteGlobs: task.input.allowedWriteGlobs,
      });

      if (!policy.allowed) {
        await fetch(`${config.controlPlaneUrl}/api/v1/worker/complete`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            orgId: run.orgId,
            runId: run.id,
            taskId: task.id,
            generation: task.generation,
            leaseEpoch: task.leaseEpoch,
            leaseOwner: config.workerId,
            status: 'failed',
            failureCode: `policy_denied:${policy.violations[0]?.code ?? 'diff_policy'}`,
            output: { violations: policy.violations },
          }),
        });
        return { processed: true, nodeKey: task.nodeKey, status: 'failed' };
      }

      // Make verifyDir readable by non-root uid=10001 inside Docker sandbox
      fs.chmodSync(scratchDir, 0o755);
      fs.chmodSync(verifyDir, 0o755);

      const commands = task.input.commands && task.input.commands.length > 0
        ? task.input.commands
        : ['node -v'];
      const shellCmd = commands.join(' && ');

      const handle = await sandboxProvider.start({
        attempt: {
          orgId: run.orgId,
          runId: run.id,
          taskId: task.id,
          generation: task.generation,
          leaseEpoch: task.leaseEpoch,
        },
        input: { digest: run.diffSha ?? '0'.repeat(64), uri: `file://${verifyDir}` },
        toolchain: { imageDigest: config.sandboxImage, language: 'node' },
        network: 'none',
        limits: {
          cpuMillis: 1000,
          memoryMiB: 512,
          pidsLimit: 128,
          timeoutSeconds: task.input.timeoutSeconds ?? 300,
        },
        command: ['sh', '-c', shellCmd],
        env: { CI: 'true' },
        deadline: new Date(Date.now() + (task.input.timeoutSeconds ?? 300) * 1000).toISOString(),
      });

      const res = await sandboxProvider.observe(handle);
      const passed = res.exitCode === 0 && !res.timedOut;

      await fetch(`${config.controlPlaneUrl}/api/v1/worker/complete`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          orgId: run.orgId,
          runId: run.id,
          taskId: task.id,
          generation: task.generation,
          leaseEpoch: task.leaseEpoch,
          leaseOwner: config.workerId,
          status: passed ? 'succeeded' : 'failed',
          failureCode: passed ? undefined : `script_exit_${res.exitCode}`,
          headSha: run.headSha,
          diffSha: run.diffSha ?? undefined,
          exitCode: res.exitCode,
          output: { commands, exitCode: res.exitCode, logs: res.stdout.slice(0, 4000) },
        }),
      });

      return { processed: true, nodeKey: task.nodeKey, status: passed ? 'succeeded' : 'failed' };
    }

    return { processed: false };
  } catch (err) {
    await fetch(`${config.controlPlaneUrl}/api/v1/worker/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        orgId: run.orgId,
        runId: run.id,
        taskId: task.id,
        generation: task.generation,
        leaseEpoch: task.leaseEpoch,
        leaseOwner: config.workerId,
        status: 'failed',
        failureCode: err instanceof Error ? err.message.slice(0, 120) : 'worker_error',
      }),
    }).catch(() => undefined);
    return { processed: true, nodeKey: task.nodeKey, status: 'failed' };
  } finally {
    clearInterval(hbTimer);
    fs.rmSync(scratchDir, { recursive: true, force: true });
  }
}

export async function startWorker(): Promise<void> {
  const config = loadWorkerConfig();
  const dockerProvider = new DockerSandboxProvider({
    workerId: config.workerId,
    gatewayNetworkName: process.env.SANDBOX_GATEWAY_NETWORK ?? 'aidevos_gateway_only',
  });

  await reapOrphanSandboxes(dockerProvider, config.workerId, new Set()).catch(() => []);

  console.log(
    `[worker:${config.workerId}] online (controlPlane=${config.controlPlaneUrl}, image=${config.sandboxImage}, lease=${config.leaseSeconds}s)`,
  );

  setInterval(() => {
    void runWorkerOnce({ config, sandboxProvider: dockerProvider });
  }, config.pollIntervalMs);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await startWorker();
}
