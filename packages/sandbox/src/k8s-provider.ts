import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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

export const IN_CLUSTER_SERVICE_ACCOUNT_TOKEN_PATH =
  '/var/run/secrets/kubernetes.io/serviceaccount/token';

const ATTEMPT_KEY_ANNOTATION = 'aidevos-open.attempt_key';

interface K8sJobVolume {
  name: string;
  emptyDir?: Record<string, unknown>;
  persistentVolumeClaim?: {
    claimName: string;
  };
}

interface K8sJobVolumeMount {
  name: string;
  mountPath: string;
  readOnly?: boolean;
  subPath?: string;
}

export interface K8sJobManifest {
  apiVersion: 'batch/v1';
  kind: 'Job';
  metadata: {
    name: string;
    namespace: string;
    labels: Record<string, string>;
    annotations: Record<string, string>;
  };
  spec: {
    backoffLimit: 0;
    ttlSecondsAfterFinished: number;
    activeDeadlineSeconds: number;
    template: {
      metadata: {
        labels: Record<string, string>;
        annotations: Record<string, string>;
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
        volumes?: K8sJobVolume[];
        containers: Array<{
          name: 'sandbox';
          image: string;
          command: string[];
          workingDir: '/workspace';
          env: Array<{ name: string; value: string }>;
          volumeMounts?: K8sJobVolumeMount[];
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

function attemptKeyOf(attempt: AttemptRef): string {
  return `${attempt.orgId}:${attempt.runId}:${attempt.taskId}:g${attempt.generation}:e${attempt.leaseEpoch}`;
}

function rejectWorkspaceTraversal(decodedPath: string): void {
  const segments = decodedPath.split(/[\\/]/);
  const hasTraversalSegment = segments.some((segment) => segment === '.' || segment === '..');
  const hasEmptyInternalSegment = segments.slice(1).some((segment) => segment === '');
  if (
    decodedPath.includes('\0') ||
    decodedPath.includes('\\') ||
    hasTraversalSegment ||
    hasEmptyInternalSegment
  ) {
    throw new Error('Workspace input URI contains path traversal or an unsafe path segment');
  }
}

function workspaceSubPathFromUri(uri: string, workspaceRoot: string): string {
  if (!path.isAbsolute(workspaceRoot)) {
    throw new Error('workspaceRoot must be an absolute path');
  }
  if (!uri.startsWith('file://')) {
    throw new Error('Shared PVC workspace handoff requires a file:// input URI');
  }

  let parsedUri: URL;
  try {
    parsedUri = new URL(uri);
  } catch {
    throw new Error('Workspace input URI is invalid');
  }
  if (parsedUri.search || parsedUri.hash) {
    throw new Error('Workspace input URI must not contain a query or fragment');
  }

  const rawPathMatch = /^file:\/\/[^/]*(\/[^?]*)/.exec(uri);
  const rawPath = rawPathMatch?.[1] ?? '';
  let decodedRawPath: string;
  try {
    decodedRawPath = decodeURIComponent(rawPath);
  } catch {
    throw new Error('Workspace input URI contains invalid percent encoding');
  }
  rejectWorkspaceTraversal(decodedRawPath);

  let workspacePath: string;
  try {
    workspacePath = fileURLToPath(parsedUri);
  } catch {
    throw new Error('Workspace input URI is not a valid local file URI');
  }

  const rootPath = path.resolve(workspaceRoot);
  const relativePath = path.relative(rootPath, workspacePath);
  if (
    !relativePath ||
    relativePath === '.' ||
    relativePath === '..' ||
    relativePath.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relativePath)
  ) {
    throw new Error('Workspace input URI resolves outside workspaceRoot');
  }
  return relativePath.split(path.sep).join('/');
}

function buildWorkspaceVolume(input: {
  input?: BlobRef;
  workspacePvcName?: string;
  workspaceRoot?: string;
  readOnly: boolean;
}): {
  volume: K8sJobVolume;
  volumeMount: K8sJobVolumeMount;
} {
  if (!input.workspacePvcName) {
    return {
      volume: { name: 'workspace', emptyDir: {} },
      volumeMount: {
        name: 'workspace',
        mountPath: '/workspace',
        readOnly: input.readOnly,
      },
    };
  }
  if (!input.workspaceRoot) {
    throw new Error('workspaceRoot is required when workspacePvcName is configured');
  }
  if (!input.input) {
    throw new Error('input BlobRef is required for shared PVC workspace handoff');
  }

  return {
    volume: {
      name: 'workspace',
      persistentVolumeClaim: {
        claimName: input.workspacePvcName,
      },
    },
    volumeMount: {
      name: 'workspace',
      mountPath: '/workspace',
      subPath: workspaceSubPathFromUri(input.input.uri, input.workspaceRoot),
      readOnly: input.readOnly,
    },
  };
}

export function buildKubernetesSandboxJobManifest(input: {
  namespace: string;
  workerId: string;
  attempt: AttemptRef;
  input?: BlobRef;
  toolchain: ToolchainRef;
  network: 'none' | 'gateway-only';
  readOnlyWorkspace?: boolean;
  runtimeClassName?: string;
  workspacePvcName?: string;
  workspaceRoot?: string;
  limits: ResourceLimits;
  command: string[];
  env: Record<string, string | undefined>;
}): K8sJobManifest {
  const attemptKey = attemptKeyOf(input.attempt);
  const shortHash = crypto.createHash('sha256').update(attemptKey).digest('hex').slice(0, 12);
  const jobName = `aidevos-sbx-${shortHash}`;
  const role = input.network === 'none' ? 'verifier' : 'agent';
  const labels: Record<string, string> = {
    'app.kubernetes.io/name': 'aidevos-open',
    'app.kubernetes.io/component': `sandbox-${role}`,
    'aidevos.io/role': role,
    'aidevos-open.managed': 'true',
    'aidevos-open.worker_id': input.workerId.replace(/[^a-zA-Z0-9._-]/g, '-').slice(0, 63),
    'aidevos-open.network': input.network,
    'aidevos-open.generation': String(input.attempt.generation),
    'aidevos-open.lease_epoch': String(input.attempt.leaseEpoch),
  };
  const annotations: Record<string, string> = {
    [ATTEMPT_KEY_ANNOTATION]: attemptKey,
  };
  const readOnlyWorkspace = input.readOnlyWorkspace === true || input.network === 'none';
  const workspace = buildWorkspaceVolume({
    input: input.input,
    workspacePvcName: input.workspacePvcName,
    workspaceRoot: input.workspaceRoot,
    readOnly: readOnlyWorkspace,
  });
  const safeEnv = filterSandboxEnv(input.env);

  return {
    apiVersion: 'batch/v1',
    kind: 'Job',
    metadata: {
      name: jobName,
      namespace: input.namespace,
      labels,
      annotations,
    },
    spec: {
      backoffLimit: 0,
      ttlSecondsAfterFinished: 600,
      activeDeadlineSeconds: Math.max(30, input.limits.timeoutSeconds),
      template: {
        metadata: { labels, annotations },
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
          volumes: [
            workspace.volume,
            { name: 'tmp', emptyDir: { sizeLimit: '512Mi' } },
          ],
          containers: [
            {
              name: 'sandbox',
              image: input.toolchain.imageDigest,
              command: input.command,
              workingDir: '/workspace',
              env: Object.entries(safeEnv).map(([name, value]) => ({ name, value })),
              volumeMounts: [
                workspace.volumeMount,
                { name: 'tmp', mountPath: '/tmp', readOnly: false },
              ],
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
  waitJob(namespace: string, jobName: string): Promise<{
    exitCode: number;
    logs: string;
    timedOut?: boolean;
  }>;
  listJobs(
    namespace: string,
    labelSelector: string,
  ): Promise<Array<{ jobName: string; attemptKey: string }>>;
  deleteJob(namespace: string, jobName: string): Promise<void>;
}

export class KubernetesJobSandboxProvider implements SandboxProvider {
  readonly name: 'kubernetes' | 'kata';
  private readonly namespace: string;
  private readonly workerId: string;
  private readonly runtimeClassName?: string;
  private readonly workspacePvcName?: string;
  private readonly workspaceRoot?: string;
  private readonly transport: K8sTransport;

  constructor(options: {
    namespace: string;
    workerId: string;
    runtimeClassName?: string;
    workspacePvcName?: string;
    workspaceRoot?: string;
    transport: K8sTransport;
  }) {
    this.namespace = options.namespace;
    this.workerId = options.workerId;
    this.runtimeClassName = options.runtimeClassName;
    this.workspacePvcName = options.workspacePvcName ?? process.env.K8S_SANDBOX_WORKSPACE_PVC;
    this.workspaceRoot = options.workspaceRoot ?? process.env.SANDBOX_WORKSPACE_ROOT;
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
    readOnlyWorkspace?: boolean;
    limits: ResourceLimits;
    command: string[];
    env: Record<string, string>;
    deadline: string;
  }): Promise<SandboxHandle> {
    const manifest = buildKubernetesSandboxJobManifest({
      namespace: this.namespace,
      workerId: this.workerId,
      attempt: input.attempt,
      input: input.input,
      toolchain: input.toolchain,
      network: input.network,
      readOnlyWorkspace: input.readOnlyWorkspace,
      runtimeClassName: this.runtimeClassName,
      workspacePvcName: this.workspacePvcName,
      workspaceRoot: this.workspaceRoot,
      limits: input.limits,
      command: input.command,
      env: input.env,
    });
    const created = await this.transport.createJob(this.namespace, manifest);
    return {
      sandboxId: created.jobName,
      provider: this.name,
      attemptKey: attemptKeyOf(input.attempt),
      startedAt: new Date().toISOString(),
    };
  }

  async observe(handle: SandboxHandle): Promise<SandboxResult> {
    const result = await this.transport.waitJob(this.namespace, handle.sandboxId);
    await this.terminate(handle).catch(() => undefined);
    return {
      exitCode: Number.isInteger(result.exitCode) ? result.exitCode : 1,
      timedOut: result.timedOut === true,
      stdout: result.logs,
      stderr: '',
    };
  }

  async *listManaged(scope: { workerId: string }): AsyncIterable<SandboxHandle> {
    const jobs = await this.transport.listJobs(
      this.namespace,
      `aidevos-open.managed=true,aidevos-open.worker_id=${scope.workerId}`,
    );
    for (const job of jobs) {
      if (!job.jobName || !job.attemptKey) continue;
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

export interface K8sHttpApiTransportOptions {
  apiServerUrl?: string;
  bearerToken?: string;
  serviceAccountTokenPath?: string;
  pollIntervalMs?: number;
  fetchImpl?: typeof fetch;
}

function readServiceAccountToken(tokenPath: string): string {
  try {
    return readFileSync(tokenPath, 'utf8').trim();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw error;
  }
}

interface K8sCondition {
  type?: string;
  status?: string;
  reason?: string;
}

interface K8sContainerStatus {
  name?: string;
  state?: {
    terminated?: {
      exitCode?: number;
    };
  };
}

interface K8sPodStatus {
  conditions?: K8sCondition[];
  containerStatuses?: K8sContainerStatus[];
}

function hasDeadlineExceeded(conditions: K8sCondition[] = []): boolean {
  return conditions.some(
    (condition) =>
      condition.status !== 'False' &&
      (condition.reason === 'DeadlineExceeded' || condition.type === 'DeadlineExceeded'),
  );
}

function terminatedExitCode(containerStatuses: K8sContainerStatus[] = []): number | undefined {
  const sandboxStatus = containerStatuses.find((status) => status.name === 'sandbox');
  const candidates = sandboxStatus ? [sandboxStatus, ...containerStatuses] : containerStatuses;
  for (const status of candidates) {
    const exitCode = status.state?.terminated?.exitCode;
    if (Number.isInteger(exitCode)) return exitCode;
  }
  return undefined;
}

/**
 * Production Kubernetes Batch/v1 & Core/v1 REST transport.
 * Uses an explicit bearer token when supplied and otherwise loads the
 * in-cluster ServiceAccount token automatically.
 */
export class K8sHttpApiTransport implements K8sTransport {
  private readonly apiServerUrl: string;
  private readonly bearerToken: string;
  private readonly pollIntervalMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: K8sHttpApiTransportOptions = {}) {
    const host = process.env.KUBERNETES_SERVICE_HOST;
    const port = process.env.KUBERNETES_SERVICE_PORT ?? '443';
    this.apiServerUrl = (
      options.apiServerUrl ??
      process.env.K8S_API_SERVER ??
      (host ? `https://${host}:${port}` : 'https://kubernetes.default.svc')
    ).replace(/\/+$/, '');
    this.bearerToken =
      options.bearerToken ??
      process.env.K8S_BEARER_TOKEN ??
      readServiceAccountToken(
        options.serviceAccountTokenPath ?? IN_CLUSTER_SERVICE_ACCOUNT_TOKEN_PATH,
      );
    this.pollIntervalMs = options.pollIntervalMs ?? 1500;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private headers(): Record<string, string> {
    return {
      accept: 'application/json',
      'content-type': 'application/json',
      ...(this.bearerToken ? { authorization: `Bearer ${this.bearerToken}` } : {}),
    };
  }

  async createJob(namespace: string, manifest: K8sJobManifest): Promise<{ jobName: string }> {
    const response = await this.fetchImpl(
      `${this.apiServerUrl}/apis/batch/v1/namespaces/${encodeURIComponent(namespace)}/jobs`,
      {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify(manifest),
      },
    );
    if (!response.ok) {
      throw new Error(`K8s createJob failed (${response.status}): ${await response.text()}`);
    }
    const created = (await response.json()) as { metadata?: { name?: string } };
    return { jobName: created.metadata?.name ?? manifest.metadata.name };
  }

  async waitJob(namespace: string, jobName: string): Promise<{
    exitCode: number;
    logs: string;
    timedOut: boolean;
  }> {
    const ns = encodeURIComponent(namespace);
    const name = encodeURIComponent(jobName);

    for (let attempt = 0; attempt < 600; attempt += 1) {
      const response = await this.fetchImpl(
        `${this.apiServerUrl}/apis/batch/v1/namespaces/${ns}/jobs/${name}`,
        {
          method: 'GET',
          headers: this.headers(),
        },
      );
      if (!response.ok) {
        throw new Error(`K8s getJob failed (${response.status}) for ${jobName}`);
      }

      const job = (await response.json()) as {
        status?: {
          succeeded?: number;
          failed?: number;
          conditions?: K8sCondition[];
          containerStatuses?: K8sContainerStatus[];
        };
      };
      const jobStatus = job.status ?? {};
      const succeeded = jobStatus.succeeded ?? 0;
      const failed = jobStatus.failed ?? 0;
      const jobTimedOut = hasDeadlineExceeded(jobStatus.conditions);
      if (succeeded === 0 && failed === 0 && !jobTimedOut) {
        await new Promise((resolve) => setTimeout(resolve, this.pollIntervalMs));
        continue;
      }

      let logs = '';
      let podStatus: K8sPodStatus = {};
      const podsResponse = await this.fetchImpl(
        `${this.apiServerUrl}/api/v1/namespaces/${ns}/pods?labelSelector=${encodeURIComponent(`job-name=${jobName}`)}`,
        { method: 'GET', headers: this.headers() },
      );
      if (podsResponse.ok) {
        const pods = (await podsResponse.json()) as {
          items?: Array<{
            metadata?: { name?: string };
            status?: K8sPodStatus;
          }>;
        };
        const pod =
          pods.items?.find((item) => terminatedExitCode(item.status?.containerStatuses) !== undefined) ??
          pods.items?.[0];
        podStatus = pod?.status ?? {};
        const podName = pod?.metadata?.name;
        if (podName) {
          const logResponse = await this.fetchImpl(
            `${this.apiServerUrl}/api/v1/namespaces/${ns}/pods/${encodeURIComponent(podName)}/log`,
            { method: 'GET', headers: this.headers() },
          );
          if (logResponse.ok) logs = await logResponse.text();
        }
      }

      const timedOut = jobTimedOut || hasDeadlineExceeded(podStatus.conditions);
      const extractedExitCode =
        terminatedExitCode(podStatus.containerStatuses) ??
        terminatedExitCode(jobStatus.containerStatuses);
      const fallbackExitCode = succeeded > 0 ? 0 : timedOut ? 124 : 1;

      return {
        exitCode: extractedExitCode ?? fallbackExitCode,
        logs,
        timedOut,
      };
    }

    return {
      exitCode: 124,
      logs: 'Kubernetes Job wait timed out.',
      timedOut: true,
    };
  }

  async listJobs(
    namespace: string,
    labelSelector: string,
  ): Promise<Array<{ jobName: string; attemptKey: string }>> {
    const response = await this.fetchImpl(
      `${this.apiServerUrl}/apis/batch/v1/namespaces/${encodeURIComponent(namespace)}/jobs?labelSelector=${encodeURIComponent(labelSelector)}`,
      { method: 'GET', headers: this.headers() },
    );
    if (!response.ok) return [];

    const data = (await response.json()) as {
      items?: Array<{
        metadata?: {
          name?: string;
          annotations?: Record<string, string>;
        };
      }>;
    };
    return (data.items ?? []).flatMap((item) => {
      const jobName = item.metadata?.name;
      const attemptKey = item.metadata?.annotations?.[ATTEMPT_KEY_ANNOTATION];
      if (!jobName || !attemptKey) return [];
      return [{ jobName, attemptKey }];
    });
  }

  async deleteJob(namespace: string, jobName: string): Promise<void> {
    await this.fetchImpl(
      `${this.apiServerUrl}/apis/batch/v1/namespaces/${encodeURIComponent(namespace)}/jobs/${encodeURIComponent(jobName)}?propagationPolicy=Background`,
      { method: 'DELETE', headers: this.headers() },
    );
  }
}
