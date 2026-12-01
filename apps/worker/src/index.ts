import { CoderBackendRegistry, DemoCoderAdapter } from '@aidevos-open/coder';
import { DEFAULT_HEARTBEAT_SECONDS, DEFAULT_LEASE_SECONDS } from '@aidevos-open/orchestration';
import { DockerSandboxProvider, evaluateDiffPolicy, reapOrphanSandboxes } from '@aidevos-open/sandbox';

export interface WorkerRuntimeConfig {
  workerId: string;
  controlPlaneUrl: string;
  concurrency: number;
  leaseSeconds: number;
  heartbeatSeconds: number;
  pollIntervalMs: number;
}

export function loadWorkerConfig(): WorkerRuntimeConfig {
  return {
    workerId: process.env.WORKER_ID ?? `worker-${process.pid}`,
    controlPlaneUrl: process.env.CONTROL_PLANE_URL ?? 'http://127.0.0.1:4100',
    concurrency: Number(process.env.WORKER_CONCURRENCY ?? 2),
    leaseSeconds: DEFAULT_LEASE_SECONDS,
    heartbeatSeconds: DEFAULT_HEARTBEAT_SECONDS,
    pollIntervalMs: Number(process.env.WORKER_POLL_MS ?? 2500),
  };
}

export async function startWorker(): Promise<void> {
  const config = loadWorkerConfig();
  const coders = new CoderBackendRegistry().register(new DemoCoderAdapter());
  const dockerProvider = new DockerSandboxProvider({
    workerId: config.workerId,
    gatewayNetworkName: process.env.SANDBOX_GATEWAY_NETWORK ?? 'aidevos_gateway_only',
  });

  // Startup orphan container reconciliation (best-effort if Docker socket is mounted)
  await reapOrphanSandboxes(dockerProvider, config.workerId, new Set()).catch(() => []);

  console.log(
    `[worker:${config.workerId}] online (controlPlane=${config.controlPlaneUrl}, concurrency=${config.concurrency}, lease=${config.leaseSeconds}s, heartbeat=${config.heartbeatSeconds}s, demoBackend=${coders.get('demo').name}, diffPolicyGuard=${typeof evaluateDiffPolicy})`,
  );

  const poll = async () => {
    try {
      const res = await fetch(`${config.controlPlaneUrl}/api/v1/worker/claim`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          workerId: config.workerId,
          leaseSeconds: config.leaseSeconds,
        }),
      });
      if (!res.ok) return;
      const data = (await res.json()) as {
        claimed?: {
          run: { id: string; orgId: string; generation: number; headSha: string | null; diffSha: string | null };
          task: { id: string; nodeKey: string; kind: string; generation: number; leaseEpoch: number };
        } | null;
      };
      if (!data.claimed) return;

      const { run, task } = data.claimed;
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
        }),
      });
    } catch {
      // Transient control-plane unavailability is retried cleanly on next poll tick
    }
  };

  setInterval(poll, config.pollIntervalMs);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await startWorker();
}
