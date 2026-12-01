import crypto from 'node:crypto';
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
import { filterSandboxEnv } from './index.js';

export interface K8sJobManifest {
  apiVersion: 'batch/v1';
  kind: 'Job';
  metadata: {
    name: string;
    namespace: string;
    labels: Record<string, string>;
  };
  spec: {
    backoffLimit: 0;
    ttlSecondsAfterFinished: number;
    activeDeadlineSeconds: number;
    template: {
      metadata: {
        labels: Record<string, string>;
      };
      spec: {
        restartPolicy: 'Never';
        automountServiceAccountToken: false;
        runtimeClassName?: string;
        securityContext: {
          runAsNonRoot: true;
          runAsUser: 10001;
          runAsGroup: 10001;
          fsGroup: 10001;
          seccompProfile: { type: 'RuntimeDefault' };
        };
        containers: Array<{
          name: 'sandbox';
          image: string;
          command: string[];
          workingDir: '/workspace';
          env: Array<{ name: string; value: string }>;
          securityContext: {
            allowPrivilegeEscalation: false;
            capabilities: { drop: ['ALL'] };
          };
          resources: {
            limits: { cpu: string; memory: string };
            requests: { cpu: string; memory: string };
          };
        }>;
      };
    };
  };
}

export function buildKubernetesSandboxJobManifest(input: {
  namespace: string;
  workerId: string;
  attempt: AttemptRef;
  toolchain: ToolchainRef;
  network: 'none' | 'gateway-only';
  runtimeClassName?: string;
  limits: ResourceLimits;
  command: string[];
  env: Record<string, string | undefined>;
}): K8sJobManifest {
  const shortHash = crypto
    .createHash('sha256')
    .update(`${input.attempt.orgId}:${input.attempt.runId}:${input.attempt.taskId}:g${input.attempt.generation}:e${input.attempt.leaseEpoch}`)
    .digest('hex')
    .slice(0, 12);
  const jobName = `aidevos-sbx-${shortHash}`;
  const labels: Record<string, string> = {
    'app.kubernetes.io/name': 'aidevos-open',
    'app.kubernetes.io/component': input.network === 'none' ? 'sandbox-verifier' : 'sandbox-agent',
    'aidevos-open.managed': 'true',
    'aidevos-open.worker_id': input.workerId.replace(/[^a-zA-Z0-9._-]/g, '-').slice(0, 63),
    'aidevos-open.network': input.network,
    'aidevos-open.generation': String(input.attempt.generation),
    'aidevos-open.lease_epoch': String(input.attempt.leaseEpoch),
  };

  const safeEnv = filterSandboxEnv(input.env);

  return {
    apiVersion: 'batch/v1',
    kind: 'Job',
    metadata: {
      name: jobName,
      namespace: input.namespace,
      labels,
    },
    spec: {
      backoffLimit: 0,
      ttlSecondsAfterFinished: 600,
      activeDeadlineSeconds: Math.max(30, input.limits.timeoutSeconds),
      template: {
        metadata: { labels },
        spec: {
          restartPolicy: 'Never',
          automountServiceAccountToken: false,
          ...(input.runtimeClassName ? { runtimeClassName: input.runtimeClassName } : {}),
          securityContext: {
            runAsNonRoot: true,
            runAsUser: 10001,
            runAsGroup: 10001,
            fsGroup: 10001,
            seccompProfile: { type: 'RuntimeDefault' },
          },
          containers: [
            {
              name: 'sandbox',
              image: input.toolchain.imageDigest,
              command: input.command,
              workingDir: '/workspace',
              env: Object.entries(safeEnv).map(([name, value]) => ({ name, value })),
              securityContext: {
                allowPrivilegeEscalation: false,
                capabilities: { drop: ['ALL'] },
              },
              resources: {
                limits: {
                  cpu: `${Math.max(100, input.limits.cpuMillis)}m`,
                  memory: `${Math.max(128, input.limits.memoryMiB)}Mi`,
                },
                requests: {
                  cpu: `${Math.max(100, Math.floor(input.limits.cpuMillis / 2))}m`,
                  memory: `${Math.max(128, Math.floor(input.limits.memoryMiB / 2))}Mi`,
                },
              },
            },
          ],
        },
      },
    },
  };
}

export interface K8sTransport {
  createJob(namespace: string, manifest: K8sJobManifest): Promise<{ jobName: string }>;
  waitJob(namespace: string, jobName: string): Promise<{ exitCode: number; logs: string }>;
  listJobs(namespace: string, labelSelector: string): Promise<Array<{ jobName: string; attemptKey: string }>>;
  deleteJob(namespace: string, jobName: string): Promise<void>;
}

export class KubernetesJobSandboxProvider implements SandboxProvider {
  readonly name: 'kubernetes' | 'kata';
  private readonly namespace: string;
  private readonly workerId: string;
  private readonly runtimeClassName?: string;
  private readonly transport: K8sTransport;

  constructor(options: {
    namespace: string;
    workerId: string;
    runtimeClassName?: string;
    transport: K8sTransport;
  }) {
    this.namespace = options.namespace;
    this.workerId = options.workerId;
    this.runtimeClassName = options.runtimeClassName;
    this.name = options.runtimeClassName === 'kata' ? 'kata' : 'kubernetes';
    this.transport = options.transport;
  }

  async hydrate(input: {
    attempt: AttemptRef;
    source: BlobRef;
    toolchain: ToolchainRef;
    registries: readonly RegistryRef[];
    deadline: string;
  }): Promise<BlobRef> {
    const digest = crypto
      .createHash('sha256')
      .update(JSON.stringify({ source: input.source.digest, image: input.toolchain.imageDigest, ns: this.namespace }))
      .digest('hex');
    return { digest, uri: input.source.uri };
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
    const manifest = buildKubernetesSandboxJobManifest({
      namespace: this.namespace,
      workerId: this.workerId,
      attempt: input.attempt,
      toolchain: input.toolchain,
      network: input.network,
      runtimeClassName: this.runtimeClassName,
      limits: input.limits,
      command: input.command,
      env: input.env,
    });
    const created = await this.transport.createJob(this.namespace, manifest);
    return {
      sandboxId: created.jobName,
      provider: this.name,
      attemptKey: `${input.attempt.orgId}:${input.attempt.runId}:${input.attempt.taskId}:g${input.attempt.generation}:e${input.attempt.leaseEpoch}`,
      startedAt: new Date().toISOString(),
    };
  }

  async observe(handle: SandboxHandle): Promise<SandboxResult> {
    const res = await this.transport.waitJob(this.namespace, handle.sandboxId);
    await this.terminate(handle).catch(() => undefined);
    return {
      exitCode: Number.isInteger(res.exitCode) ? res.exitCode : 1,
      timedOut: false,
      stdout: res.logs,
      stderr: '',
    };
  }

  async *listManaged(scope: { workerId: string }): AsyncIterable<SandboxHandle> {
    const jobs = await this.transport.listJobs(
      this.namespace,
      `aidevos-open.managed=true,aidevos-open.worker_id=${scope.workerId}`,
    );
    for (const job of jobs) {
      yield {
        sandboxId: job.jobName,
        provider: this.name,
        attemptKey: job.attemptKey,
        startedAt: new Date().toISOString(),
      };
    }
  }

  async terminate(handle: SandboxHandle): Promise<void> {
    await this.transport.deleteJob(this.namespace, handle.sandboxId);
  }
}
