import { CoderBackendRegistry, DemoCoderAdapter } from '@aidevos-open/coder';
import { DEFAULT_HEARTBEAT_SECONDS, DEFAULT_LEASE_SECONDS } from '@aidevos-open/orchestration';

export interface WorkerRuntimeConfig {
  workerId: string;
  controlPlaneUrl: string;
  concurrency: number;
  leaseSeconds: number;
  heartbeatSeconds: number;
}

export function loadWorkerConfig(): WorkerRuntimeConfig {
  return {
    workerId: process.env.WORKER_ID ?? `worker-${process.pid}`,
    controlPlaneUrl: process.env.CONTROL_PLANE_URL ?? 'http://127.0.0.1:4100',
    concurrency: Number(process.env.WORKER_CONCURRENCY ?? 2),
    leaseSeconds: DEFAULT_LEASE_SECONDS,
    heartbeatSeconds: DEFAULT_HEARTBEAT_SECONDS,
  };
}

export async function startWorker(): Promise<void> {
  const config = loadWorkerConfig();
  const coders = new CoderBackendRegistry().register(new DemoCoderAdapter());
  console.log(
    `[worker:${config.workerId}] initialized (controlPlane=${config.controlPlaneUrl}, concurrency=${config.concurrency}, lease=${config.leaseSeconds}s, heartbeat=${config.heartbeatSeconds}s, demoBackend=${coders.get('demo').name})`,
  );
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await startWorker();
}
