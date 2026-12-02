import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type {
  AttemptRef,
  BlobRef,
  RegistryRef,
  ResourceLimits,
  SandboxHandle,
  SandboxProvider,
  SandboxResult,
  ToolchainRef,
} from '@aidevos-open/contracts';
import { buildHardenedDockerSpec } from './index.js';

function demuxDockerLogs(raw: Buffer): string {
  if (raw.length < 8) return raw.toString('utf8');
  let offset = 0;
  const parts: Buffer[] = [];
  while (offset + 8 <= raw.length) {
    const streamType = raw[offset];
    if (streamType !== 1 && streamType !== 2 && streamType !== 0) {
      return raw.toString('utf8');
    }
    const frameLen = raw.readUInt32BE(offset + 4);
    if (offset + 8 + frameLen > raw.length) {
      return raw.toString('utf8');
    }
    parts.push(raw.subarray(offset + 8, offset + 8 + frameLen));
    offset += 8 + frameLen;
  }
  return Buffer.concat(parts).toString('utf8');
}

function resolveFileUriDir(uri: string): string | null {
  if (!uri.startsWith('file://')) return null;
  const localPath = path.resolve(uri.slice('file://'.length));
  try {
    if (fs.existsSync(localPath) && fs.statSync(localPath).isDirectory()) {
      return localPath;
    }
  } catch {
    return null;
  }
  return null;
}

export interface DockerEngineClientOptions {
  socketPath?: string;
  workerId: string;
  gatewayNetworkName?: string;
  /**
   * Optional shared Docker named volume mounted in the worker at `workspaceMountRoot`.
   * When set, sibling sandbox containers mount the same named volume and set WorkingDir
   * to the workspace subpath inside it — solving Docker-out-of-Docker path translation on macOS & Linux.
   */
  sharedVolumeName?: string;
  workspaceMountRoot?: string;
  /** When true, Phase-1 hydrate runs an isolated `--ignore-scripts` container when package.json is present. */
  enableContainerHydrate?: boolean;
}

function dockerRequest(
  socketPath: string,
  method: string,
  reqPath: string,
  body?: unknown,
): Promise<{ status: number; raw: Buffer }> {
  return new Promise((resolve, reject) => {
    const payload = body !== undefined ? JSON.stringify(body) : undefined;
    const req = http.request(
      {
        socketPath,
        path: reqPath,
        method,
        headers: payload
          ? {
              'content-type': 'application/json',
              'content-length': Buffer.byteLength(payload),
            }
          : undefined,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode ?? 500, raw: Buffer.concat(chunks) }));
      },
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function attemptKeyOf(a: AttemptRef): string {
  return `${a.orgId}:${a.runId}:${a.taskId}:g${a.generation}:e${a.leaseEpoch}`;
}

export function shouldMountWorkspaceReadOnly(input: {
  network: 'none' | 'gateway-only';
  readOnlyWorkspace?: boolean;
}): boolean {
  return input.readOnlyWorkspace === true || input.network === 'none';
}

/**
 * Real Docker Engine API two-phase SandboxProvider (zero external Dockerode dependency).
 * Enforces:
 * - non-root uid=10001, CapDrop=ALL, no-new-privileges, strict env allowlist
 * - gateway-only (agent, :rw) vs network=none (verifier, :ro + writable /tmp tmpfs)
 * - shared Docker volume translation for Compose Docker-out-of-Docker
 * - hard deadline timeout enforcement in observe()
 * - label-driven orphan container reaping
 */
export class DockerSandboxProvider implements SandboxProvider {
  readonly name = 'docker' as const;
  private readonly socketPath: string;
  private readonly workerId: string;
  private readonly gatewayNetworkName: string;
  private readonly sharedVolumeName?: string;
  private readonly workspaceMountRoot?: string;
  private readonly enableContainerHydrate: boolean;
  private readonly deadlines = new Map<string, number>();

  constructor(options: DockerEngineClientOptions) {
    this.socketPath = options.socketPath ?? '/var/run/docker.sock';
    this.workerId = options.workerId;
    this.gatewayNetworkName = options.gatewayNetworkName ?? 'aidevos_gateway_only';
    this.sharedVolumeName = options.sharedVolumeName ?? process.env.SANDBOX_SHARED_VOLUME;
    this.workspaceMountRoot = options.workspaceMountRoot ?? process.env.SANDBOX_WORKSPACE_ROOT;
    this.enableContainerHydrate =
      options.enableContainerHydrate ?? process.env.ENABLE_CONTAINER_HYDRATE === 'true';
  }

  private resolveContainerMount(
    workspaceDir: string | null,
    readOnly: boolean,
  ): { binds?: string[]; workingDir: string } {
    if (!workspaceDir) return { workingDir: '/workspace' };
    const mode = readOnly ? 'ro' : 'rw';
    if (this.sharedVolumeName && this.workspaceMountRoot) {
      const rootAbs = path.resolve(this.workspaceMountRoot);
      const rel = path.relative(rootAbs, workspaceDir);
      if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
        const sub = rel ? `/shared-workspaces/${rel.split(path.sep).join('/')}` : '/shared-workspaces';
        return {
          binds: [`${this.sharedVolumeName}:/shared-workspaces:${mode}`],
          workingDir: sub,
        };
      }
    }
    return {
      binds: [`${workspaceDir}:/workspace:${mode}`],
      workingDir: '/workspace',
    };
  }

  async hydrate(input: {
    attempt: AttemptRef;
    source: BlobRef;
    toolchain: ToolchainRef;
    registries: readonly RegistryRef[];
    deadline: string;
  }): Promise<BlobRef> {
    const workspaceDir = resolveFileUriDir(input.source.uri);
    let lockfileHash = 'no-lockfile';
    if (workspaceDir) {
      for (const lockName of ['pnpm-lock.yaml', 'package-lock.json', 'yarn.lock', 'go.sum', 'poetry.lock']) {
        const full = path.join(workspaceDir, lockName);
        if (fs.existsSync(full)) {
          lockfileHash = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
          break;
        }
      }
    }

    // Phase 1 real container hydrate when enabled and package.json exists (--ignore-scripts mandatory)
    if (
      this.enableContainerHydrate &&
      workspaceDir &&
      fs.existsSync(path.join(workspaceDir, 'package.json'))
    ) {
      const npmRegistry = input.registries.find((r) => r.ecosystem === 'npm')?.url;
      const hydrateCmd = fs.existsSync(path.join(workspaceDir, 'pnpm-lock.yaml'))
        ? 'pnpm install --frozen-lockfile --ignore-scripts'
        : 'npm ci --ignore-scripts';
      const hydrateNetwork = process.env.SANDBOX_HYDRATE_NETWORK ?? 'bridge';
      const origGatewayNet = this.gatewayNetworkName;
      const hydrateProvider = new DockerSandboxProvider({
        socketPath: this.socketPath,
        workerId: this.workerId,
        gatewayNetworkName: hydrateNetwork === 'host' ? origGatewayNet : hydrateNetwork,
        sharedVolumeName: this.sharedVolumeName,
        workspaceMountRoot: this.workspaceMountRoot,
        enableContainerHydrate: false,
      });
      const handle = await hydrateProvider.start({
        attempt: input.attempt,
        input: input.source,
        toolchain: input.toolchain,
        network: 'gateway-only',
        limits: { cpuMillis: 2000, memoryMiB: 2048, pidsLimit: 256, timeoutSeconds: 300 },
        command: ['sh', '-c', hydrateCmd],
        env: {
          CI: 'true',
          HOME: '/tmp',
          ...(npmRegistry ? { NPM_CONFIG_REGISTRY: npmRegistry } : {}),
        },
        deadline: input.deadline,
      });
      const res = await hydrateProvider.observe(handle);
      if (res.exitCode !== 0 || res.timedOut) {
        throw new Error(
          `Phase-1 hydrate failed (exit=${res.exitCode}, timedOut=${res.timedOut}): ${res.stdout.slice(0, 500)}`,
        );
      }
    }

    const digest = crypto
      .createHash('sha256')
      .update(
        JSON.stringify({
          source: input.source.digest,
          image: input.toolchain.imageDigest,
          lockfileHash,
          registries: input.registries.map((r) => `${r.ecosystem}:${r.url}`),
        }),
      )
      .digest('hex');

    return {
      digest,
      uri: input.source.uri,
    };
  }

  async start(input: {
    attempt: AttemptRef;
    input: BlobRef;
    toolchain: ToolchainRef;
    network: 'none' | 'gateway-only';
    readOnlyWorkspace?: boolean;
    limits: ResourceLimits;
    command: string[];
    env: Record<string, string>;
    deadline: string;
  }): Promise<SandboxHandle> {
    const spec = buildHardenedDockerSpec({
      attempt: input.attempt,
      toolchain: input.toolchain,
      network: input.network,
      gatewayNetworkName: this.gatewayNetworkName,
      limits: input.limits,
      env: { HOME: '/tmp', ...input.env },
      command: input.command,
      workerId: this.workerId,
    });

    const workspaceDir = resolveFileUriDir(input.input.uri);
    const readOnlyWorkspace = shouldMountWorkspaceReadOnly(input);
    const mount = this.resolveContainerMount(workspaceDir, readOnlyWorkspace);

    const envList = Object.entries(spec.env).map(([k, v]) => `${k}=${v}`);
    const createRes = await dockerRequest(this.socketPath, 'POST', '/containers/create', {
      Image: spec.image,
      User: spec.user,
      Cmd: spec.command,
      Env: envList,
      Labels: spec.labels,
      WorkingDir: mount.workingDir,
      HostConfig: {
        NetworkMode: spec.networkMode,
        CapDrop: spec.capDrop,
        SecurityOpt: spec.securityOpt,
        NanoCpus: spec.nanoCpus,
        Memory: spec.memoryBytes,
        PidsLimit: spec.pidsLimit,
        AutoRemove: false,
        Tmpfs: { '/tmp': 'rw,nosuid,exec,size=512m' },
        ...(mount.binds ? { Binds: mount.binds } : {}),
      },
    });

    if (createRes.status >= 400) {
      throw new Error(`Docker container create failed (${createRes.status}): ${createRes.raw.toString('utf8')}`);
    }
    const created = JSON.parse(createRes.raw.toString('utf8')) as { Id: string };

    const parsedDeadline = Date.parse(input.deadline);
    const timeoutDeadline = Date.now() + Math.max(5, input.limits.timeoutSeconds) * 1000;
    this.deadlines.set(
      created.Id,
      Number.isFinite(parsedDeadline) ? Math.min(parsedDeadline, timeoutDeadline) : timeoutDeadline,
    );

    const startRes = await dockerRequest(
      this.socketPath,
      'POST',
      `/containers/${encodeURIComponent(created.Id)}/start`,
    );
    if (startRes.status >= 400) {
      this.deadlines.delete(created.Id);
      await this.terminate({
        sandboxId: created.Id,
        provider: 'docker',
        attemptKey: attemptKeyOf(input.attempt),
        startedAt: new Date().toISOString(),
      }).catch(() => undefined);
      throw new Error(`Docker container start failed (${startRes.status})`);
    }

    return {
      sandboxId: created.Id,
      provider: 'docker',
      attemptKey: attemptKeyOf(input.attempt),
      startedAt: new Date().toISOString(),
    };
  }

  async observe(handle: SandboxHandle): Promise<SandboxResult> {
    const deadlineMs = this.deadlines.get(handle.sandboxId) ?? Date.now() + 300_000;
    const remainingMs = Math.max(500, deadlineMs - Date.now());

    let timedOut = false;
    let statusCode = 1;
    let timer: NodeJS.Timeout | undefined;

    try {
      const waitPromise = dockerRequest(
        this.socketPath,
        'POST',
        `/containers/${encodeURIComponent(handle.sandboxId)}/wait`,
      ).then((waitRes) => ({ kind: 'done' as const, waitRes }));

      const timeoutPromise = new Promise<{ kind: 'timeout' }>((resolve) => {
        timer = setTimeout(() => resolve({ kind: 'timeout' }), remainingMs);
      });

      const outcome = await Promise.race([waitPromise, timeoutPromise]);
      if (outcome.kind === 'timeout') {
        timedOut = true;
        statusCode = 124;
      } else if (outcome.waitRes.status < 400) {
        const parsed = JSON.parse(outcome.waitRes.raw.toString('utf8')) as { StatusCode?: unknown };
        // Fail closed unless StatusCode is an explicit integer
        statusCode = Number.isInteger(parsed.StatusCode) ? (parsed.StatusCode as number) : 1;
      }
    } finally {
      if (timer) clearTimeout(timer);
      this.deadlines.delete(handle.sandboxId);
    }

    const logRes = await dockerRequest(
      this.socketPath,
      'GET',
      `/containers/${encodeURIComponent(handle.sandboxId)}/logs?stdout=1&stderr=1`,
    ).catch(() => ({ status: 500, raw: Buffer.alloc(0) }));
    const logs = demuxDockerLogs(logRes.raw);

    await this.terminate(handle).catch(() => undefined);

    return {
      exitCode: statusCode,
      timedOut,
      stdout: logs,
      stderr: timedOut ? 'Sandbox execution exceeded deadline and was terminated.' : '',
    };
  }

  async *listManaged(scope: { workerId: string }): AsyncIterable<SandboxHandle> {
    const filters = encodeURIComponent(
      JSON.stringify({
        label: [`aidevos-open.managed=true`, `aidevos-open.worker_id=${scope.workerId}`],
      }),
    );
    const res = await dockerRequest(
      this.socketPath,
      'GET',
      `/containers/json?all=1&filters=${filters}`,
    );
    if (res.status >= 400) return;
    const rows = JSON.parse(res.raw.toString('utf8')) as Array<{
      Id: string;
      Created?: number;
      Labels?: Record<string, string>;
    }>;
    for (const row of rows) {
      const l = row.Labels ?? {};
      yield {
        sandboxId: row.Id,
        provider: 'docker',
        attemptKey: `${l['aidevos-open.org_id'] ?? ''}:${l['aidevos-open.run_id'] ?? ''}:${l['aidevos-open.task_id'] ?? ''}:g${l['aidevos-open.generation'] ?? '0'}:e${l['aidevos-open.lease_epoch'] ?? '0'}`,
        startedAt: row.Created ? new Date(row.Created * 1000).toISOString() : new Date().toISOString(),
      };
    }
  }

  async terminate(handle: SandboxHandle): Promise<void> {
    this.deadlines.delete(handle.sandboxId);
    await dockerRequest(
      this.socketPath,
      'DELETE',
      `/containers/${encodeURIComponent(handle.sandboxId)}?force=1&v=1`,
    );
  }
}

export async function reapOrphanSandboxes(
  provider: SandboxProvider,
  workerId: string,
  activeAttemptKeys: ReadonlySet<string>,
): Promise<string[]> {
  const terminated: string[] = [];
  for await (const handle of provider.listManaged({ workerId })) {
    if (!activeAttemptKeys.has(handle.attemptKey)) {
      await provider.terminate(handle);
      terminated.push(handle.sandboxId);
    }
  }
  return terminated;
}
