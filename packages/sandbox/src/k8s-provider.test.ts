import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildKubernetesSandboxJobManifest,
  K8sHttpApiTransport,
  KubernetesJobSandboxProvider,
} from './k8s-provider.js';

type ManifestInput = Parameters<typeof buildKubernetesSandboxJobManifest>[0];

const baseManifestInput: ManifestInput = {
  namespace: 'aidevos-open',
  workerId: 'k8s-worker-1',
  attempt: { orgId: 'o1', runId: 'r1', taskId: 't1', generation: 2, leaseEpoch: 3 },
  toolchain: { imageDigest: 'ghcr.io/corp/node@sha256:abc', language: 'node' },
  network: 'none',
  runtimeClassName: 'kata',
  limits: { cpuMillis: 2000, memoryMiB: 2048, pidsLimit: 256, timeoutSeconds: 300 },
  command: ['pnpm', 'test'],
  env: {},
};

function manifestInput(overrides: Partial<ManifestInput> = {}): ManifestInput {
  return {
    ...baseManifestInput,
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function queuedFetch(responses: Response[]): typeof fetch {
  return async () => {
    const response = responses.shift();
    if (!response) throw new Error('Unexpected fetch call');
    return response;
  };
}

describe('054 KubernetesJobSandboxProvider hardening', () => {
  it('emits dual NetworkPolicy labels and the exact attempt annotation', () => {
    const verifier = buildKubernetesSandboxJobManifest(manifestInput());
    const agent = buildKubernetesSandboxJobManifest(
      manifestInput({ network: 'gateway-only', readOnlyWorkspace: true }),
    );
    const expectedAttemptKey = 'o1:r1:t1:g2:e3';

    for (const manifest of [verifier, agent]) {
      expect(manifest.spec.backoffLimit).toBe(0);
      expect(manifest.spec.template.spec.automountServiceAccountToken).toBe(false);
      expect(manifest.spec.template.spec.securityContext.runAsUser).toBe(10001);
      expect(manifest.metadata.annotations['aidevos-open.attempt_key']).toBe(expectedAttemptKey);
      expect(manifest.spec.template.metadata.annotations['aidevos-open.attempt_key']).toBe(
        expectedAttemptKey,
      );
    }

    expect(verifier.metadata.labels['app.kubernetes.io/component']).toBe('sandbox-verifier');
    expect(verifier.metadata.labels['aidevos.io/role']).toBe('verifier');
    expect(verifier.spec.template.metadata.labels['app.kubernetes.io/component']).toBe('sandbox-verifier');
    expect(verifier.spec.template.metadata.labels['aidevos.io/role']).toBe('verifier');

    expect(agent.metadata.labels['app.kubernetes.io/component']).toBe('sandbox-agent');
    expect(agent.metadata.labels['aidevos.io/role']).toBe('agent');
    expect(agent.spec.template.metadata.labels['app.kubernetes.io/component']).toBe('sandbox-agent');
    expect(agent.spec.template.metadata.labels['aidevos.io/role']).toBe('agent');
  });

  it('keeps the hardened env allowlist and uses a 512Mi writable tmp volume', () => {
    const manifest = buildKubernetesSandboxJobManifest(
      manifestInput({
        env: {
          CI: 'true',
          DATABASE_URL: 'postgres://leaked',
          GITLAB_TOKEN: 'blocked-token',
        },
      }),
    );
    const podSpec = manifest.spec.template.spec;

    expect(podSpec.containers[0]?.env).toEqual([{ name: 'CI', value: 'true' }]);
    expect(podSpec.volumes).toContainEqual({
      name: 'tmp',
      emptyDir: { sizeLimit: '512Mi' },
    });
    expect(podSpec.containers[0]?.volumeMounts?.[1]).toEqual({
      name: 'tmp',
      mountPath: '/tmp',
      readOnly: false,
    });
  });

  it('hands off a shared PVC workspace with a safe relative subPath', () => {
    const verifier = buildKubernetesSandboxJobManifest(
      manifestInput({
        input: { digest: 'a'.repeat(64), uri: 'file:///shared-workspaces/team/run-1' },
        workspacePvcName: 'sandbox-workspaces',
        workspaceRoot: '/shared-workspaces',
      }),
    );
    const agent = buildKubernetesSandboxJobManifest(
      manifestInput({
        network: 'gateway-only',
        readOnlyWorkspace: true,
        input: { digest: 'b'.repeat(64), uri: 'file:///shared-workspaces/team/run-2' },
        workspacePvcName: 'sandbox-workspaces',
        workspaceRoot: '/shared-workspaces',
      }),
    );

    expect(verifier.spec.template.spec.volumes?.[0]).toEqual({
      name: 'workspace',
      persistentVolumeClaim: { claimName: 'sandbox-workspaces' },
    });
    expect(verifier.spec.template.spec.containers[0]?.volumeMounts?.[0]).toEqual({
      name: 'workspace',
      mountPath: '/workspace',
      subPath: 'team/run-1',
      readOnly: true,
    });
    expect(agent.spec.template.spec.containers[0]?.volumeMounts?.[0]).toEqual({
      name: 'workspace',
      mountPath: '/workspace',
      subPath: 'team/run-2',
      readOnly: true,
    });
  });

  it('rejects path traversal and non-local workspace inputs fail-closed', () => {
    const unsafeUris = [
      'file:///shared-workspaces/../escape',
      'file:///shared-workspaces/%2E%2E/escape',
      'file:///shared-workspaces/team/../../escape',
      's3://bucket/team/run-1',
    ];

    for (const uri of unsafeUris) {
      expect(() =>
        buildKubernetesSandboxJobManifest(
          manifestInput({
            input: { digest: 'a'.repeat(64), uri },
            workspacePvcName: 'sandbox-workspaces',
            workspaceRoot: '/shared-workspaces',
          }),
        ),
      ).toThrow();
    }
  });

  it('runs the provider lifecycle and preserves a custom transport timeout bit', async () => {
    const deleted: string[] = [];
    const provider = new KubernetesJobSandboxProvider({
      namespace: 'aidevos-open',
      workerId: 'w-k8s',
      runtimeClassName: 'kata',
      transport: {
        async createJob(_namespace, manifest) {
          return { jobName: manifest.metadata.name };
        },
        async waitJob() {
          return { exitCode: 0, logs: 'all tests passed', timedOut: false };
        },
        async listJobs() {
          return [];
        },
        async deleteJob(_namespace, jobName) {
          deleted.push(jobName);
        },
      },
    });

    const handle = await provider.start({
      attempt: { orgId: 'o1', runId: 'r1', taskId: 't1', generation: 1, leaseEpoch: 1 },
      input: { digest: 'a'.repeat(64), uri: 'file:///shared-workspaces/team/run-1' },
      toolchain: { imageDigest: 'node:22-alpine@sha256:1', language: 'node' },
      network: 'none',
      limits: { cpuMillis: 1000, memoryMiB: 512, pidsLimit: 128, timeoutSeconds: 120 },
      command: ['pnpm', 'test'],
      env: {},
      deadline: new Date(Date.now() + 60_000).toISOString(),
    });
    const result = await provider.observe(handle);

    expect(result.exitCode).toBe(0);
    expect(result.timedOut).toBe(false);
    expect(deleted).toEqual([handle.sandboxId]);
  });

  it('round-trips the full attemptKey through Job annotations and listManaged', async () => {
    const attempt = {
      orgId: 'org:one',
      runId: 'run:two',
      taskId: 'task:three',
      generation: 12,
      leaseEpoch: 34,
    };
    const expectedAttemptKey = 'org:one:run:two:task:three:g12:e34';
    const manifest = buildKubernetesSandboxJobManifest(manifestInput({ attempt }));
    const transport = new K8sHttpApiTransport({
      apiServerUrl: 'https://kubernetes.test',
      bearerToken: 'explicit-token',
      fetchImpl: queuedFetch([
        jsonResponse({
          items: [
            {
              metadata: {
                name: 'managed-job',
                annotations: { 'aidevos-open.attempt_key': expectedAttemptKey },
              },
            },
            {
              metadata: {
                name: 'legacy-job-without-annotation',
                labels: { 'aidevos-open.generation': '12' },
              },
            },
          ],
        }),
      ]),
    });
    const provider = new KubernetesJobSandboxProvider({
      namespace: 'aidevos-open',
      workerId: 'w1',
      transport,
    });
    const managed = [];
    for await (const handle of provider.listManaged({ workerId: 'w1' })) {
      managed.push(handle);
    }

    expect(manifest.metadata.annotations['aidevos-open.attempt_key']).toBe(expectedAttemptKey);
    expect(managed).toHaveLength(1);
    expect(managed[0]?.attemptKey).toBe(expectedAttemptKey);
  });

  it('loads the in-cluster ServiceAccount token when no bearer token is explicit', async () => {
    const temporaryDirectory = await mkdtemp(path.join(tmpdir(), 'aidevos--k8s-token-'));
    const tokenPath = path.join(temporaryDirectory, 'token');
    const authorizations: string[] = [];

    try {
      await writeFile(tokenPath, 'service-account-token\n', 'utf8');
      const transport = new K8sHttpApiTransport({
        apiServerUrl: 'https://kubernetes.test',
        serviceAccountTokenPath: tokenPath,
        fetchImpl: async (_input, init) => {
          const headers = init?.headers as Record<string, string> | undefined;
          authorizations.push(headers?.authorization ?? '');
          return jsonResponse({ items: [] });
        },
      });

      await transport.listJobs('aidevos-open', 'aidevos-open.managed=true');
      expect(authorizations).toEqual(['Bearer service-account-token']);
    } finally {
      await rm(temporaryDirectory, { recursive: true, force: true });
    }
  });

  it('reports DeadlineExceeded as timedOut and returns terminated exitCode', async () => {
    const transport = new K8sHttpApiTransport({
      apiServerUrl: 'https://kubernetes.test',
      bearerToken: 'explicit-token',
      pollIntervalMs: 0,
      fetchImpl: queuedFetch([
        jsonResponse({
          status: {
            failed: 1,
            conditions: [
              { type: 'Failed', status: 'True', reason: 'DeadlineExceeded' },
            ],
          },
        }),
        jsonResponse({
          items: [
            {
              metadata: { name: 'timeout-pod' },
              status: {
                containerStatuses: [
                  {
                    name: 'sandbox',
                    state: { terminated: { exitCode: 137 } },
                  },
                ],
              },
            },
          ],
        }),
        new Response('deadline exceeded'),
        jsonResponse({}),
      ]),
    });
    const provider = new KubernetesJobSandboxProvider({
      namespace: 'aidevos-open',
      workerId: 'w1',
      transport,
    });

    const result = await provider.observe({
      sandboxId: 'timeout-job',
      provider: 'kubernetes',
      attemptKey: 'o:r:t:g1:e1',
      startedAt: new Date().toISOString(),
    });

    expect(result.timedOut).toBe(true);
    expect(result.exitCode).toBe(137);
    expect(result.stdout).toBe('deadline exceeded');
  });

  it('extracts the real container exit code for non-timeout failures', async () => {
    const transport = new K8sHttpApiTransport({
      apiServerUrl: 'https://kubernetes.test',
      bearerToken: 'explicit-token',
      pollIntervalMs: 0,
      fetchImpl: queuedFetch([
        jsonResponse({ status: { failed: 1 } }),
        jsonResponse({
          items: [
            {
              metadata: { name: 'failed-pod' },
              status: {
                containerStatuses: [
                  {
                    name: 'sandbox',
                    state: { terminated: { exitCode: 42 } },
                  },
                ],
              },
            },
          ],
        }),
        new Response('command failed'),
        jsonResponse({}),
      ]),
    });
    const provider = new KubernetesJobSandboxProvider({
      namespace: 'aidevos-open',
      workerId: 'w1',
      transport,
    });

    const result = await provider.observe({
      sandboxId: 'failed-job',
      provider: 'kubernetes',
      attemptKey: 'o:r:t:g1:e1',
      startedAt: new Date().toISOString(),
    });

    expect(result.timedOut).toBe(false);
    expect(result.exitCode).toBe(42);
  });
});
