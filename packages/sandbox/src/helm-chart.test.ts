import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);

const templateNames = [
  'serviceaccount-rbac.yaml',
  'control-plane-deployment.yaml',
  'control-plane-service.yaml',
  'worker-deployment.yaml',
  'networkpolicy-sandbox.yaml',
] as const;

const here = path.dirname(fileURLToPath(import.meta.url));
const chartDirectory = path.resolve(here, '../../../deploy/k8s/helm/aidevos-open');
const templateDirectory = path.join(chartDirectory, 'templates');

async function readTemplate(templateName: string): Promise<string> {
  return readFile(path.join(templateDirectory, templateName), 'utf8');
}

async function findHelm(): Promise<boolean> {
  try {
    await execFileAsync('helm', ['version', '--short']);
    return true;
  } catch (error) {
    const failure = error as { code?: string };
    if (failure.code === 'ENOENT') return false;
    throw error;
  }
}

describe('aidevos-open production Helm chart', () => {
  it('contains all declared hardened templates without commercialization content', async () => {
    const templates = await Promise.all(templateNames.map((templateName) => readTemplate(templateName)));
    const forbiddenTerms = [
      'billing',
      'pricing',
      'stripe',
      'wechat',
      'alipay',
      'checkout',
      'subscription',
    ];

    for (const template of templates) {
      for (const forbiddenTerm of forbiddenTerms) {
        expect(template.toLowerCase()).not.toContain(forbiddenTerm);
      }
    }
  });

  it('enforces hardened identities and capability policy on both workloads', async () => {
    const controlPlane = await readTemplate('control-plane-deployment.yaml');
    const worker = await readTemplate('worker-deployment.yaml');

    for (const template of [controlPlane, worker]) {
      expect(template).toContain('runAsNonRoot: true');
      expect(template).toContain('runAsUser: 10001');
      expect(template).toContain('allowPrivilegeEscalation: false');
      expect(template).toContain('drop:');
      expect(template).toContain('- ALL');
      expect(template).toContain('seccompProfile:');
      expect(template).toContain('type: RuntimeDefault');
    }

    expect(worker).not.toContain('docker.sock');
    expect(worker).not.toContain('DATABASE_URL');
  });

  it('grants only the worker Job and pod-log permissions required by the sandbox runtime', async () => {
    const rbac = await readTemplate('serviceaccount-rbac.yaml');

    expect(rbac).toContain('kind: ServiceAccount');
    expect(rbac).toContain('name: {{ .Release.Name }}-control-plane');
    expect(rbac).toContain('name: {{ .Release.Name }}-worker');
    expect(rbac).toContain('apiGroups: ["batch"]');
    expect(rbac).toContain('resources: ["jobs"]');
    expect(rbac).toContain('verbs: ["create", "get", "list", "watch", "delete"]');
    expect(rbac).toContain('resources: ["pods", "pods/log"]');
    expect(rbac).toContain('verbs: ["get", "list", "watch"]');
  });

  it('keeps verifier egress closed and agent egress gateway-only', async () => {
    const networkPolicy = await readTemplate('networkpolicy-sandbox.yaml');

    expect(networkPolicy.match(/kind: NetworkPolicy/g)).toHaveLength(2);
    expect(networkPolicy).toContain('aidevos.io/role: verifier');
    expect(networkPolicy).toContain('egress: []');
    expect(networkPolicy).toContain('aidevos.io/role: agent');
    expect(networkPolicy).toContain('kubernetes.io/metadata.name: kube-system');
    expect(networkPolicy).toContain('kubernetes.io/metadata.name: llm-gateway');
    expect(networkPolicy).toContain('port: 53');
    expect(networkPolicy).toContain('port: 443');
    expect(networkPolicy).toContain('port: 4199');
  });

  it('renders every manifest cleanly when Helm is installed', async () => {
    if (!(await findHelm())) return;

    const { stdout } = await execFileAsync('helm', [
      'template',
      'aidevos-open',
      chartDirectory,
      '--namespace',
      'aidevos-open',
    ]);

    expect(stdout).toContain('kind: Deployment');
    expect(stdout).toContain('kind: ServiceAccount');
    expect(stdout).toContain('kind: Role');
    expect(stdout).toContain('kind: RoleBinding');
    expect(stdout).toContain('kind: Service');
    expect(stdout).toContain('kind: NetworkPolicy');
  });
});
