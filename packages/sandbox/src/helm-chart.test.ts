import { execFile, execFileSync } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);

const templateNames = [
  'serviceaccount-rbac.yaml',
  'control-plane-deployment.yaml',
  'control-plane-service.yaml',
  'worker-deployment.yaml',
  'networkpolicy-sandbox.yaml',
  'pdb.yaml',
  'migration-job.yaml',
  'workspace-pvc.yaml',
  'ingress.yaml',
] as const;

const legacyTemplateNames = [
  'control-plane.yaml',
  'worker.yaml',
  'service.yaml',
  'rbac.yaml',
  'network-policy.yaml',
] as const;

const valuesNames = ['values.yaml', 'values-kind.yaml'] as const;

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const chartDirectory = path.join(root, 'deploy/k8s/helm/aidevos-open');
const templateDirectory = path.join(chartDirectory, 'templates');
const verificationScript = path.join(root, 'scripts/verify-k8s-kind-smoke.mjs');

interface RenderedResource {
  apiVersion: string;
  kind: string;
  name: string;
}

interface SelfCheckResult {
  status: number;
  stdout: string;
}

async function readChartFile(fileName: string): Promise<string> {
  return readFile(path.join(chartDirectory, fileName), 'utf8');
}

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

function parseScalar(rawValue: string): string {
  const value = rawValue.trim();
  if (value.startsWith('"') && value.endsWith('"')) return JSON.parse(value) as string;
  if (value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1).replaceAll("''", "'");
  }
  return value;
}

function parseYamlDocuments(rendered: string): RenderedResource[] {
  return rendered
    .split(/^---\s*$/m)
    .map((document) => document.trim())
    .filter(Boolean)
    .map((document) => {
      const lines = document.split(/\r?\n/);
      const apiVersion = lines
        .find((line) => /^apiVersion:\s*/.test(line))
        ?.replace(/^apiVersion:\s*/, '');
      const kind = lines.find((line) => /^kind:\s*/.test(line))?.replace(/^kind:\s*/, '');
      let insideMetadata = false;
      let name: string | undefined;

      for (const line of lines) {
        if (/^metadata:\s*$/.test(line)) {
          insideMetadata = true;
          continue;
        }
        if (insideMetadata && /^ {2}name:\s*(.+)$/.test(line)) {
          name = parseScalar(line.replace(/^ {2}name:\s*/, ''));
          break;
        }
        if (insideMetadata && /^\S/.test(line)) {
          insideMetadata = false;
        }
      }

      expect(apiVersion, `Missing apiVersion in rendered document:\n${document}`).toBeTruthy();
      expect(kind, `Missing kind in rendered document:\n${document}`).toBeTruthy();
      expect(name, `Missing metadata.name in rendered document:\n${document}`).toBeTruthy();

      return {
        apiVersion: parseScalar(apiVersion ?? ''),
        kind: parseScalar(kind ?? ''),
        name: parseScalar(name ?? ''),
      };
    });
}

function runSelfCheck(): SelfCheckResult {
  try {
    const stdout = execFileSync(process.execPath, [verificationScript, '--self-check'], {
      cwd: root,
      encoding: 'utf8',
    });
    return { status: 0, stdout };
  } catch (error) {
    const failure = error as Error & { status?: number; stdout?: string };
    return { status: failure.status ?? 1, stdout: failure.stdout ?? '' };
  }
}

describe('aidevos-open production Helm chart', () => {
  it('runs the Kubernetes smoke self-check with exit code 0 and PASS output', () => {
    const result = runSelfCheck();

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('[k8s-smoke] PASS:');
  });

  it('parses a ServiceAccount manifest that ends after metadata', async () => {
    const scriptModule = (await import(pathToFileURL(verificationScript).href)) as {
      metadataIdentity: (document: string) => string;
    };
    const serviceAccount = [
      'apiVersion: v1',
      'kind: ServiceAccount',
      'metadata:',
      '  name: eof-service-account',
      '  namespace: smoke-system',
    ].join('\n');

    expect(scriptModule.metadataIdentity(serviceAccount)).toBe(
      'v1/ServiceAccount/smoke-system/eof-service-account',
    );
  });

  it('removes all legacy duplicate templates and keeps the hardened set', async () => {
    const templateFiles = await readdir(templateDirectory);

    for (const legacyTemplate of legacyTemplateNames) {
      expect(templateFiles).not.toContain(legacyTemplate);
    }
    for (const templateName of templateNames) {
      expect(templateFiles).toContain(templateName);
    }
  });

  it('contains hardened templates without commercialization content', async () => {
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
      expect(template).toContain('name: corp-ca');
      expect(template).toContain('optional: true');
    }

    expect(worker).not.toContain('docker.sock');
    expect(worker).not.toContain('DATABASE_URL');
    expect(worker).not.toContain('VAULT_TOKEN');
    expect(worker).not.toContain('OIDC_CLIENT_SECRET');
  });

  it('wires writable state and production migration, PVC, ingress, S3, OIDC, and Vault settings', async () => {
    const values = await readChartFile('values.yaml');
    const controlPlane = await readTemplate('control-plane-deployment.yaml');
    const worker = await readTemplate('worker-deployment.yaml');
    const migration = await readTemplate('migration-job.yaml');
    const workspacePvc = await readTemplate('workspace-pvc.yaml');
    const ingress = await readTemplate('ingress.yaml');

    expect(values).toContain('migrations:');
    expect(values).toContain('persistence:');
    expect(values).toContain('workspacePvc:');
    expect(values).toContain('ingress:');
    expect(values).toContain('objectStore:');
    expect(values).toContain('mode: filesystem');
    expect(values).toContain('oidcBrowser:');
    expect(values).toContain('vault:');

    for (const template of [controlPlane, worker]) {
      expect(template).toContain('mountPath: /var/lib/aidevos');
      expect(template).toContain('name: aidevos-data');
      expect(template).toContain('name: OBJECT_STORE_MODE');
      expect(template).toContain('name: OBJECT_STORE_ROOT');
      expect(template).toContain('name: MIRROR_ROOT');
      expect(template).toContain('name: OBJECT_STORE_ENDPOINT');
      expect(template).toContain('name: OBJECT_STORE_ACCESS_KEY');
      expect(template).toContain('name: OBJECT_STORE_SECRET_KEY');
    }

    expect(controlPlane).toContain('name: OIDC_CLIENT_ID');
    expect(controlPlane).toContain('name: OIDC_CLIENT_SECRET');
    expect(controlPlane).toContain('name: VAULT_ADDR');
    expect(controlPlane).toContain('name: VAULT_TOKEN');
    expect(migration).toContain('helm.sh/hook: pre-install,pre-upgrade');
    expect(migration).toContain('- packages/db/dist/migrate.js');
    expect(migration).toContain('name: {{ .Values.secrets.postgresMigrationSecretName }}');
    expect(migration).not.toContain('name: {{ .Values.secrets.postgresSecretName }}');
    expect(migration).toContain('runAsNonRoot: true');
    expect(migration).toContain('- ALL');
    expect(workspacePvc).toContain('kind: PersistentVolumeClaim');
    expect(workspacePvc).toContain('name: {{ .Values.worker.workspacePvcName }}');
    expect(ingress).toContain('kind: Ingress');
    expect(ingress).toContain('name: {{ $.Release.Name }}-control-plane');
  });

  it('wires hmac/kms attestation, optional runtime, sandbox image, and PVC handoff', async () => {
    const controlPlane = await readTemplate('control-plane-deployment.yaml');
    const worker = await readTemplate('worker-deployment.yaml');
    const pdb = await readTemplate('pdb.yaml');

    expect(controlPlane).toContain('ATTESTATION_HMAC_SECRET');
    expect(controlPlane).toContain('key: hmac_secret');
    expect(controlPlane).toContain('name: ATTESTATION_KEY_ID');
    expect(controlPlane).toContain(
      'value: {{ .Values.controlPlane.attestationKeyId | quote }}',
    );
    expect(controlPlane).toContain('ATTESTATION_PUBLIC_KEY_PEM');
    expect(controlPlane).toContain('key: public_key_pem');
    expect(controlPlane).toContain('ATTESTATION_PRIVATE_KEY_PEM');
    expect(controlPlane).toContain('key: private_key_pem');
    expect(controlPlane).toContain('optional: true');
    expect(controlPlane).toContain('controlPlane.attestationMode must be hmac or kms');

    expect(worker).toContain('{{ if .Values.worker.runtimeClassName }}');
    expect(worker).toContain('name: K8S_RUNTIME_CLASS');
    expect(worker).toContain('name: SANDBOX_IMAGE');
    expect(worker).toContain('name: ENABLE_CONTAINER_HYDRATE');
    expect(worker).toContain('name: HYDRATE_REGISTRIES');
    expect(worker).toContain('join "," .Values.worker.hydrateRegistries | quote');
    expect(worker).toContain('name: K8S_SANDBOX_WORKSPACE_PVC');
    expect(worker).toContain('name: SANDBOX_WORKSPACE_ROOT');
    expect(worker).toContain('persistentVolumeClaim:');
    expect(worker).toContain('claimName: {{ .Values.worker.workspacePvcName }}');

    expect(pdb).toContain('name: {{ .Release.Name }}-control-plane-pdb');
  });

  it('uses the 0.3.1 CLI-ready sandbox image and separates migration credentials', async () => {
    const chart = await readChartFile('Chart.yaml');
    const values = await readChartFile('values.yaml');
    const migration = await readTemplate('migration-job.yaml');

    expect(chart).toContain('version: 0.3.1');
    expect(chart).toContain('appVersion: "0.3.1"');
    expect(values).toContain('image: ghcr.io/cmzz/open-aidevos-control-plane:0.3.1');
    expect(values).toContain('image: ghcr.io/cmzz/open-aidevos-worker:0.3.1');
    expect(values).toContain(
      'sandboxImage: "ghcr.io/cmzz/open-aidevos-sandbox-node-codex:0.3.1"',
    );
    expect(values).toContain('postgresMigrationSecretName: "aidevos-open-pg-migrator"');
    expect(migration).toContain('name: {{ .Values.secrets.postgresMigrationSecretName }}');
    expect(migration).not.toContain('{{ .Values.secrets.postgresSecretName }}');
  });

  it('requires shared filesystem object storage for multi-replica deployments', async () => {
    const values = await readChartFile('values.yaml');
    const controlPlane = await readTemplate('control-plane-deployment.yaml');
    const worker = await readTemplate('worker-deployment.yaml');

    expect(values).toContain('existingClaim: "aidevos-open-objects"');
    expect(values).toContain('allowEphemeralMultiReplica: false');
    for (const template of [controlPlane, worker]) {
      expect(template).toContain('objectStore.filesystem.existingClaim');
      expect(template).toContain('objectStore.filesystem.allowEphemeralMultiReplica');
      expect(template).toContain(
        'claimName: {{ .Values.objectStore.filesystem.existingClaim }}',
      );
    }
    expect(controlPlane).toContain('multiple control-plane replicas');
    expect(worker).toContain('multiple worker replicas');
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

  it('keeps verifier egress closed and parameterizes agent and hydrate egress', async () => {
    const networkPolicy = await readTemplate('networkpolicy-sandbox.yaml');

    expect(networkPolicy.match(/kind: NetworkPolicy/g)).toHaveLength(3);
    expect(networkPolicy).toContain('aidevos.io/role: verifier');
    expect(networkPolicy).toContain('egress: []');
    expect(networkPolicy).toContain('aidevos.io/role: agent');
    expect(networkPolicy).toContain('kubernetes.io/metadata.name: kube-system');
    expect(networkPolicy).toContain(
      'kubernetes.io/metadata.name: {{ .Values.networkPolicy.gatewayNamespace | quote }}',
    );
    expect(networkPolicy).toContain(
      '{{ toYaml .Values.networkPolicy.gatewayPodSelector | nindent 14 }}',
    );
    expect(networkPolicy).toContain('port: 53');
    expect(networkPolicy).toContain('port: 443');
    expect(networkPolicy).toContain('port: 4199');
    expect(networkPolicy).toContain('name: {{ .Release.Name }}-sandbox-hydrate-mirrors-only');
    expect(networkPolicy).toContain('aidevos.io/role: hydrate');
    expect(networkPolicy).toContain(
      'kubernetes.io/metadata.name: {{ .Values.networkPolicy.hydrateMirrorNamespace | quote }}',
    );
    expect(networkPolicy).toContain(
      '{{ toYaml .Values.networkPolicy.hydrateMirrorPodSelector | nindent 14 }}',
    );
    expect(networkPolicy).toContain('{{ range .Values.networkPolicy.hydrateMirrorCidrs }}');
    expect(networkPolicy).toContain('port: 4873');
    expect(networkPolicy).toContain('port: 8080');
  });

  it('preserves hydrate mirror selectors in rendered Helm output', async () => {
    if (!(await findHelm())) return;

    const { stdout } = await execFileAsync('helm', [
      'template',
      'aidevos-open',
      chartDirectory,
      '--namespace',
      'aidevos-open',
      '--values',
      path.join(chartDirectory, 'values.yaml'),
    ]);
    const hydratePolicy = stdout
      .split(/^---\s*$/m)
      .find(
        (document) =>
          document.includes('kind: NetworkPolicy') &&
          document.includes('aidevos.io/role: hydrate'),
      );

    expect(hydratePolicy).toBeDefined();
    expect(hydratePolicy).toContain('kubernetes.io/metadata.name: "package-mirrors"');
    expect(hydratePolicy).toContain('app.kubernetes.io/component: package-mirror');
    expect(hydratePolicy).toContain('port: 53');
    expect(hydratePolicy).toContain('port: 443');
    expect(hydratePolicy).toContain('port: 4873');
    expect(hydratePolicy).toContain('port: 8080');
    expect(hydratePolicy).not.toContain('{{ .Values.networkPolicy.hydrateMirrorNamespace');
    expect(hydratePolicy).not.toContain('{{ toYaml .Values.networkPolicy.hydrateMirrorPodSelector');
  });

  it('provides local kind/k3s values with dev auth, hmac attestation, and no runtime class', async () => {
    const valuesKind = await readChartFile('values-kind.yaml');

    expect(valuesKind).toContain('replicas: 1');
    expect(valuesKind).toContain('authMode: dev');
    expect(valuesKind).toContain('attestationMode: hmac');
    expect(valuesKind).toContain('runtimeClassName: ""');
  });

  it('renders and lints both values files with zero duplicate resource identities', async () => {
    if (!(await findHelm())) return;

    for (const valuesName of valuesNames) {
      const valuesPath = path.join(chartDirectory, valuesName);

      await execFileAsync('helm', [
        'lint',
        '--strict',
        chartDirectory,
        '--values',
        valuesPath,
      ]);

      const { stdout } = await execFileAsync('helm', [
        'template',
        'aidevos-open',
        chartDirectory,
        '--namespace',
        'aidevos-open',
        '--values',
        valuesPath,
      ]);
      const resources = parseYamlDocuments(stdout);
      const identities = resources.map((resource) => `${resource.kind}/${resource.name}`);

      expect(resources.length).toBeGreaterThan(0);
      expect(new Set(identities).size).toBe(resources.length);
    }
  });

  it('renders the optional ingress and workspace PVC when explicitly enabled', async () => {
    if (!(await findHelm())) return;

    const { stdout } = await execFileAsync('helm', [
      'template',
      'aidevos-open',
      chartDirectory,
      '--namespace',
      'aidevos-open',
      '--values',
      path.join(chartDirectory, 'values.yaml'),
      '--set',
      'ingress.enabled=true',
      '--set',
      'persistence.workspacePvc.create=true',
    ]);
    const resources = parseYamlDocuments(stdout);

    expect(resources).toContainEqual({
      apiVersion: 'networking.k8s.io/v1',
      kind: 'Ingress',
      name: 'aidevos-open',
    });
    expect(resources).toContainEqual({
      apiVersion: 'v1',
      kind: 'PersistentVolumeClaim',
      name: 'aidevos-open-workspace',
    });
  });
});
