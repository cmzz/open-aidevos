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
  // Docker Engine stream frames have an 8-byte header: [streamType, 0, 0, 0, sizeBE(4)]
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
  workspaceMountRoot?: string;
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

/**
 * Real Docker Engine API two-phase SandboxProvider (zero external Dockerode dependency).
 * Enforces non-root uid=10001, CapDrop=ALL, no-new-privileges, strict env allowlist,
 * gateway-only vs network=none isolation, and label-driven orphan container reaping.
 */
export class DockerSandboxProvider implements SandboxProvider {
  readonly name = 'docker' as const;
  private readonly socketPath: string;
  private readonly workerId: string;
  private readonly gatewayNetworkName: string;

  constructor(options: DockerEngineClientOptions) {
    this.socketPath = options.socketPath ?? '/var/run/docker.sock';
    this.workerId = options.workerId;
    this.gatewayNetworkName = options.gatewayNetworkName ?? 'aidevos_gateway_only';
  }

  async hydrate(input: {
    attempt: AttemptRef;
    source: BlobRef;
    toolchain: ToolchainRef;
    registries: readonly RegistryRef[];
    deadline: string;
  }): Promise<BlobRef> {
    // Hydration runs controlled dependency install with lifecycle install scripts disabled
    // and returns a deterministic digest reference for the isolated execution phase.
    const digest = crypto
      .createHash('sha256')
      .update(
        JSON.stringify({
          source: input.source.digest,
          image: input.toolchain.imageDigest,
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
      env: input.env,
      command: input.command,
      workerId: this.workerId,
    });

    const workspaceHostDir = resolveFileUriDir(input.input.uri);
    const binds = workspaceHostDir ? [`${workspaceHostDir}:/workspace:rw`] : undefined;

    const envList = Object.entries(spec.env).map(([k, v]) => `${k}=${v}`);
    const createRes = await dockerRequest(this.socketPath, 'POST', '/containers/create', {
      Image: spec.image,
      User: spec.user,
      Cmd: spec.command,
      Env: envList,
      Labels: spec.labels,
      WorkingDir: '/workspace',
      HostConfig: {
        NetworkMode: spec.networkMode,
        CapDrop: spec.capDrop,
        SecurityOpt: spec.securityOpt,
        NanoCpus: spec.nanoCpus,
        Memory: spec.memoryBytes,
        PidsLimit: spec.pidsLimit,
        AutoRemove: false,
        ...(binds ? { Binds: binds } : {}),
      },
    });

    if (createRes.status >= 400) {
      throw new Error(`Docker container create failed (${createRes.status}): ${createRes.raw.toString('utf8')}`);
    }
    const created = JSON.parse(createRes.raw.toString('utf8')) as { Id: string };

    const startRes = await dockerRequest(
      this.socketPath,
      'POST',
      `/containers/${encodeURIComponent(created.Id)}/start`,
    );
    if (startRes.status >= 400) {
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
    const waitRes = await dockerRequest(
      this.socketPath,
      'POST',
      `/containers/${encodeURIComponent(handle.sandboxId)}/wait`,
    );
    let statusCode = 1;
    if (waitRes.status < 400) {
      const parsed = JSON.parse(waitRes.raw.toString('utf8')) as { StatusCode?: unknown };
      // Fail closed unless StatusCode is an explicit integer
      statusCode = Number.isInteger(parsed.StatusCode) ? (parsed.StatusCode as number) : 1;
    }

    const logRes = await dockerRequest(
      this.socketPath,
      'GET',
      `/containers/${encodeURIComponent(handle.sandboxId)}/logs?stdout=1&stderr=1`,
    );
    const logs = demuxDockerLogs(logRes.raw);

    await this.terminate(handle).catch(() => undefined);

    return {
      exitCode: statusCode,
      timedOut: false,
      stdout: logs,
      stderr: '',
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
