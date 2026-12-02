import { describe, expect, it } from 'vitest';
import { buildKubernetesSandboxJobManifest, KubernetesJobSandboxProvider } from './k8s-provider.js';

describe('009 KubernetesJobSandboxProvider & Kata hardening', () => {
  it('builds a Kata hardened Job manifest with backoffLimit=0, no SA token, and strict env allowlist', () => {
    const manifest = buildKubernetesSandboxJobManifest({
      namespace: 'aidevos-open',
      workerId: 'k8s-worker-1',
      attempt: { orgId: 'o1', runId: 'r1', taskId: 't1', generation: 2, leaseEpoch: 3 },
      toolchain: { imageDigest: 'ghcr.io/corp/node@sha256:abc', language: 'node' },
      network: 'none',
      runtimeClassName: 'kata',
      limits: { cpuMillis: 2000, memoryMiB: 2048, pidsLimit: 256, timeoutSeconds: 300 },
      command: ['pnpm', 'test'],
      env: {
        CI: 'true',
        DATABASE_URL: 'postgres://leaked',
        GITLAB_TOKEN: 'glpat-leaked',
      },
    });

    expect(manifest.spec.backoffLimit).toBe(0);
    expect(manifest.spec.template.spec.runtimeClassName).toBe('kata');
    expect(manifest.spec.template.spec.automountServiceAccountToken).toBe(false);
    expect(manifest.spec.template.spec.securityContext.runAsUser).toBe(10001);
    expect(manifest.metadata.labels['aidevos-open.network']).toBe('none');
    expect(manifest.spec.template.spec.containers[0]?.env).toEqual([{ name: 'CI', value: 'true' }]);
  });

  it('runs lifecycle through pluggable K8s transport and terminates cleanly after observe', async () => {
    const deleted: string[] = [];
    const provider = new KubernetesJobSandboxProvider({
      namespace: 'aidevos-open',
      workerId: 'w-k8s',
      runtimeClassName: 'kata',
      transport: {
        async createJob(_ns, m) {
          return { jobName: m.metadata.name };
        },
        async waitJob() {
          return { exitCode: 0, logs: 'all tests passed' };
        },
        async listJobs() {
          return [];
        },
        async deleteJob(_ns, jobName) {
          deleted.push(jobName);
        },
      },
    });

    const handle = await provider.start({
      attempt: { orgId: 'o1', runId: 'r1', taskId: 't1', generation: 1, leaseEpoch: 1 },
      input: { digest: 'a'.repeat(64), uri: 's3://b/in' },
      toolchain: { imageDigest: 'node:22-alpine@sha256:1', language: 'node' },
      network: 'none',
      limits: { cpuMillis: 1000, memoryMiB: 512, pidsLimit: 128, timeoutSeconds: 120 },
      command: ['pnpm', 'test'],
      env: {},
      deadline: new Date(Date.now() + 60_000).toISOString(),
    });
    const res = await provider.observe(handle);
    expect(res.exitCode).toBe(0);
    expect(deleted).toEqual([handle.sandboxId]);
  });

  it('mounts a requested gateway-only workspace read-only', () => {
    const manifest = buildKubernetesSandboxJobManifest({
      namespace: 'aidevos-open', workerId: 'w',
      attempt: { orgId: 'o', runId: 'r', taskId: 't', generation: 1, leaseEpoch: 1 },
      toolchain: { imageDigest: 'node@sha256:1', language: 'node' }, network: 'gateway-only',
      readOnlyWorkspace: true, limits: { cpuMillis: 1000, memoryMiB: 512, pidsLimit: 128, timeoutSeconds: 120 },
      command: ['test'], env: {},
    });
    expect(manifest.spec.template.spec.containers[0]?.volumeMounts?.[0]?.readOnly).toBe(true);
  });
});
