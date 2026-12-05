import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptPath = fileURLToPath(import.meta.url);
const root = resolve(dirname(scriptPath), '..');
const chartDirectory = resolve(root, 'deploy/k8s/helm/aidevos-open');
const chartPath = resolve(chartDirectory, 'Chart.yaml');
const valuesPath = resolve(chartDirectory, 'values.yaml');
const kindValuesPath = resolve(chartDirectory, 'values-kind.yaml');
const networkPolicyPath = resolve(chartDirectory, 'templates/networkpolicy-sandbox.yaml');
const controlPlaneDeploymentPath = resolve(
  chartDirectory,
  'templates/control-plane-deployment.yaml',
);
const workerDeploymentPath = resolve(chartDirectory, 'templates/worker-deployment.yaml');
const migrationJobPath = resolve(chartDirectory, 'templates/migration-job.yaml');
const providerPath = resolve(root, 'packages/sandbox/src/k8s-provider.ts');

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function read(path) {
  return readFileSync(path, 'utf8');
}

function expectContains(content, expected, label) {
  assert(content.includes(expected), `${label} must contain ${JSON.stringify(expected)}`);
}

function expectContainsEither(content, expectedValues, label) {
  assert(
    expectedValues.some((expected) => content.includes(expected)),
    `${label} must contain one of ${expectedValues.map((expected) => JSON.stringify(expected)).join(', ')}`,
  );
}

function parseVersion(content, label) {
  const match = /^version:\s*["']?([^"'\s]+)["']?\s*$/m.exec(content);
  assert(match, `${label} must declare a version`);
  return match[1];
}

function readWorkerValue(content, key, label) {
  const lines = content.split(/\r?\n/);
  const workerIndex = lines.findIndex((line) => /^worker:\s*$/.test(line));
  assert(workerIndex >= 0, `${label} must declare a worker block`);

  for (let index = workerIndex + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (/^[^\s#]/.test(line)) {
      break;
    }
    const match = new RegExp(`^\\s{2}${key}:\\s*(.+?)\\s*$`).exec(line);
    if (match) {
      return match[1].replace(/^["']|["']$/g, '');
    }
  }

  throw new Error(`${label} must declare worker.${key}`);
}

function splitManifestDocuments(rendered) {
  return rendered
    .split(/^---\s*$/m)
    .map((document) => document.trim())
    .filter((document) => document.length > 0);
}

function documentKind(document) {
  return /^kind:\s*(\S+)\s*$/m.exec(document)?.[1] ?? '';
}

function readIndentedBlock(document, blockName) {
  const lines = document.split(/\r?\n/);
  const headerPattern = new RegExp(`^${blockName}:\\s*$`);
  const headerIndex = lines.findIndex((line) => headerPattern.test(line));
  const blockLines = [];

  if (headerIndex < 0) {
    return blockLines;
  }

  for (let index = headerIndex + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (/^[^\s#]/.test(line)) {
      break;
    }
    if (/^\s+/.test(line)) {
      blockLines.push(line);
    }
  }

  return blockLines;
}

function readBlockScalar(blockLines, key) {
  const firstContentLine = blockLines.find((line) => /^\s*[^#\s]/.test(line));
  const indentation = firstContentLine?.match(/^\s*/)?.[0].length ?? 0;
  const valuePattern = new RegExp(`^\\s{${indentation}}${key}:\\s*(.+?)\\s*$`);

  for (const line of blockLines) {
    const match = valuePattern.exec(line);
    if (match) {
      return match[1].replace(/^["']|["']$/g, '');
    }
  }

  return undefined;
}

export function metadataIdentity(document) {
  const apiVersion = /^apiVersion:\s*(\S+)\s*$/m.exec(document)?.[1];
  const kind = documentKind(document);
  const metadata = readIndentedBlock(document, 'metadata');
  const name = readBlockScalar(metadata, 'name');
  const namespace = readBlockScalar(metadata, 'namespace') ?? 'default';
  assert(apiVersion && kind && name, `manifest is missing apiVersion, kind, or metadata.name:\n${document}`);
  return `${apiVersion}/${kind}/${namespace}/${name}`;
}

function assertUniqueManifests(documents) {
  const seen = new Set();
  for (const document of documents) {
    const identity = metadataIdentity(document);
    assert(!seen.has(identity), `duplicate Kubernetes manifest identity: ${identity}`);
    seen.add(identity);
  }
}

function assertNetworkPolicyEgressIsolation(documents) {
  const policies = documents.filter((document) => documentKind(document) === 'NetworkPolicy');
  assert(policies.length === 3, 'rendering must contain exactly three sandbox NetworkPolicies');

  const verifierPolicy = policies.find((document) =>
    /aidevos\.io\/role:\s*verifier/.test(document),
  );
  const agentPolicy = policies.find((document) => /aidevos\.io\/role:\s*agent/.test(document));
  const hydratePolicy = policies.find((document) =>
    /aidevos\.io\/role:\s*hydrate/.test(document),
  );
  assert(verifierPolicy, 'verifier NetworkPolicy is missing');
  assert(agentPolicy, 'agent NetworkPolicy is missing');
  assert(hydratePolicy, 'hydrate NetworkPolicy is missing');

  for (const policy of [verifierPolicy, agentPolicy, hydratePolicy]) {
    expectContains(policy, 'policyTypes:', 'sandbox NetworkPolicy');
    expectContains(policy, '- Ingress', 'sandbox NetworkPolicy');
    expectContains(policy, '- Egress', 'sandbox NetworkPolicy');
    expectContains(policy, 'ingress: []', 'sandbox NetworkPolicy');
  }

  expectContains(verifierPolicy, 'egress: []', 'verifier NetworkPolicy');
  assert(
    !/^\s+egress:\s*\[\s*\]\s*$/m.test(agentPolicy),
    'agent NetworkPolicy must allow only explicit gateway egress',
  );
  expectContains(agentPolicy, 'kubernetes.io/metadata.name: kube-system', 'agent NetworkPolicy');
  expectContains(agentPolicy, 'podSelector:', 'agent NetworkPolicy');
  expectContains(agentPolicy, 'port: 443', 'agent NetworkPolicy');
  expectContains(hydratePolicy, 'sandbox-hydrate-mirrors-only', 'hydrate NetworkPolicy');
  expectContains(hydratePolicy, 'kubernetes.io/metadata.name: kube-system', 'hydrate NetworkPolicy');
  expectContains(hydratePolicy, 'port: 53', 'hydrate NetworkPolicy');
  expectContains(hydratePolicy, 'egress:', 'hydrate NetworkPolicy');
  expectContains(hydratePolicy, '- to:', 'hydrate NetworkPolicy');
  expectContainsEither(
    hydratePolicy,
    [
      'kubernetes.io/metadata.name: "package-mirrors"',
      'kubernetes.io/metadata.name: {{ .Values.networkPolicy.hydrateMirrorNamespace | quote }}',
    ],
    'hydrate NetworkPolicy',
  );
  expectContainsEither(
    hydratePolicy,
    [
      'app.kubernetes.io/component: package-mirror',
      '{{ toYaml .Values.networkPolicy.hydrateMirrorPodSelector | nindent 14 }}',
    ],
    'hydrate NetworkPolicy',
  );
  for (const port of ['443', '4873', '8080']) {
    expectContains(hydratePolicy, `port: ${port}`, 'hydrate NetworkPolicy');
  }

  const networkPolicyTemplate = read(networkPolicyPath);
  expectContains(
    networkPolicyTemplate,
    'kubernetes.io/metadata.name: {{ .Values.networkPolicy.hydrateMirrorNamespace | quote }}',
    'hydrate NetworkPolicy template',
  );
  expectContains(
    networkPolicyTemplate,
    '{{ toYaml .Values.networkPolicy.hydrateMirrorPodSelector | nindent 14 }}',
    'hydrate NetworkPolicy template',
  );
  expectContains(
    networkPolicyTemplate,
    '{{ range .Values.networkPolicy.hydrateMirrorCidrs }}',
    'hydrate NetworkPolicy template',
  );
}

function assertNoRawSecretLiterals(documents) {
  const sensitiveName =
    /(?:SECRET|TOKEN(?!_ENDPOINT)|PASSWORD|PASSWD|PRIVATE[_-]?KEY|API[_-]?KEY|CREDENTIAL|DATABASE_URL|DB_.*URL)/i;
  const environmentValue = /-\s+name:\s*([^\n]+)\n\s+value:\s*([^\n]+)/g;

  for (const document of documents) {
    for (const match of document.matchAll(environmentValue)) {
      assert(
        !sensitiveName.test(match[1]),
        `pod spec contains a raw secret literal for ${match[1].trim()}`,
      );
    }

    if (documentKind(document) === 'Secret') {
      assert(
        !/(?:data|stringData):\s*\{[^}]+\}/.test(document),
        'Secret manifests must not contain inline literal data',
      );
      for (const blockName of ['data', 'stringData']) {
        const block = readIndentedBlock(document, blockName).join('\n');
        assert(!block.trim(), `Secret ${blockName} must not contain raw literal values`);
      }
    }
  }
}

function assertWorkloadSecurity(documents) {
  const workloadKinds = new Set(['Pod', 'Deployment', 'StatefulSet', 'DaemonSet', 'Job']);
  const workloads = documents.filter((document) => workloadKinds.has(documentKind(document)));
  assert(workloads.length > 0, 'rendering must contain at least one Kubernetes workload');

  for (const workload of workloads) {
    expectContains(workload, 'runAsNonRoot: true', `${documentKind(workload)} security context`);
    expectContains(workload, 'runAsUser: 10001', `${documentKind(workload)} security context`);
    expectContains(workload, 'allowPrivilegeEscalation: false', `${documentKind(workload)} security context`);
    expectContains(workload, 'drop:', `${documentKind(workload)} capabilities`);
    expectContains(workload, '- ALL', `${documentKind(workload)} capabilities`);
  }
}

function verifyRenderedManifests(rendered) {
  const documents = splitManifestDocuments(rendered);
  assert(documents.length > 0, 'helm template produced no Kubernetes manifests');
  assertUniqueManifests(documents);
  assertNetworkPolicyEgressIsolation(documents);
  assertNoRawSecretLiterals(documents);
  assertWorkloadSecurity(documents);
}

function verifyProviderInvariants(providerSource) {
  const compactSource = providerSource.replace(/\s+/g, ' ');
  const requiredFragments = [
    "'app.kubernetes.io/component': `sandbox-${role}`",
    "'aidevos.io/role': role",
    'name: jobName, namespace: input.namespace, labels, annotations,',
    'metadata: { labels, annotations }',
    'runAsNonRoot: true',
    'runAsUser: 10001',
    'allowPrivilegeEscalation: false',
    "capabilities: { drop: ['ALL'] }",
    'subPath: workspaceSubPathFromUri(input.input.uri, input.workspaceRoot)',
    'const safeEnv = filterSandboxEnv(input.env);',
    'env: Object.entries(safeEnv).map(([name, value]) => ({ name, value }))',
    'IN_CLUSTER_SERVICE_ACCOUNT_CA_PATH',
    'rejectUnauthorized: true',
    'caBundleConfigMap',
    "manifest.metadata.labels['aidevos-open.phase'] = 'hydrate'",
    "manifest.metadata.labels['aidevos.io/role'] = 'hydrate'",
    "manifest.spec.template.metadata.labels['aidevos.io/role'] = 'hydrate'",
    'pnpm install --frozen-lockfile --ignore-scripts',
    'npm ci --ignore-scripts',
    'SERVICE_ACCOUNT_TOKEN_TTL_MS',
    'const cacheExpired = Date.now() >= this.serviceAccountTokenExpiresAt;',
    'if (response.status !== 401 || this.staticBearerToken !== undefined)',
    'return await send(true);',
  ];

  for (const fragment of requiredFragments) {
    expectContains(compactSource, fragment, 'KubernetesSandboxProvider');
  }

  const validationStart = providerSource.indexOf('function workspaceSubPathFromUri');
  const validationEnd = providerSource.indexOf('function buildWorkspaceVolume');
  assert(
    validationStart >= 0 && validationEnd > validationStart,
    'KubernetesSandboxProvider must define fail-closed subPath validation',
  );
  const validation = providerSource.slice(validationStart, validationEnd);
  for (const fragment of [
    'path.isAbsolute(workspaceRoot)',
    "uri.startsWith('file://')",
    'parsedUri.search || parsedUri.hash',
    'decodeURIComponent(rawPath)',
    'rejectWorkspaceTraversal(decodedRawPath)',
    "relativePath === '..'",
    "relativePath.startsWith(`..${path.sep}`)",
    'path.isAbsolute(relativePath)',
  ]) {
    expectContains(validation, fragment, 'KubernetesSandboxProvider subPath validation');
  }
  assert(
    (validation.match(/throw new Error/g) ?? []).length >= 7,
    'KubernetesSandboxProvider subPath validation must fail closed on every unsafe input',
  );

  const traversalStart = providerSource.indexOf('function rejectWorkspaceTraversal');
  const traversalEnd = providerSource.indexOf('function workspaceSubPathFromUri');
  const traversalValidation = providerSource.slice(traversalStart, traversalEnd);
  for (const fragment of [
    "decodedPath.includes('\\0')",
    "decodedPath.includes('\\\\')",
    "segment === '.' || segment === '..'",
    'hasEmptyInternalSegment',
  ]) {
    expectContains(traversalValidation, fragment, 'KubernetesSandboxProvider traversal validation');
  }
}

function verifyChartInputs() {
  const chart = read(chartPath);
  const values = read(valuesPath);
  const kindValues = read(kindValuesPath);
  const controlPlane = read(controlPlaneDeploymentPath);
  const worker = read(workerDeploymentPath);
  const migration = read(migrationJobPath);

  assert(parseVersion(chart, 'Chart.yaml') === '0.3.1', 'Chart.yaml version must be 0.3.1');
  expectContains(chart, 'appVersion: "0.3.1"', 'Chart.yaml appVersion');
  assert(
    readWorkerValue(values, 'sandboxImage', 'values.yaml') ===
      'ghcr.io/cmzz/open-aidevos-sandbox-node-codex:0.3.1',
    'values.yaml worker.sandboxImage must be ghcr.io/cmzz/open-aidevos-sandbox-node-codex:0.3.1',
  );
  assert(
    readWorkerValue(kindValues, 'sandboxImage', 'values-kind.yaml') === 'node:22-alpine',
    'values-kind.yaml worker.sandboxImage must be node:22-alpine',
  );

  for (const expected of [
    'image: ghcr.io/cmzz/open-aidevos-control-plane:0.3.1',
    'image: ghcr.io/cmzz/open-aidevos-worker:0.3.1',
    'enableContainerHydrate: true',
    'hydrateRegistries:',
    'attestationKeyId: "prod-v1"',
    'existingClaim: "aidevos-open-objects"',
    'allowEphemeralMultiReplica: false',
    'postgresMigrationSecretName: "aidevos-open-pg-migrator"',
  ]) {
    expectContains(values, expected, 'values.yaml production defaults');
  }

  expectContains(migration, 'name: {{ .Values.secrets.postgresMigrationSecretName }}', 'migration Job');
  assert(
    !migration.includes('{{ .Values.secrets.postgresSecretName }}'),
    'migration Job must not use the runtime PostgreSQL secret',
  );
  expectContains(worker, 'name: ENABLE_CONTAINER_HYDRATE', 'worker hydration settings');
  expectContains(worker, 'name: HYDRATE_REGISTRIES', 'worker hydration settings');
  expectContains(
    worker,
    'join "," .Values.worker.hydrateRegistries | quote',
    'worker hydration settings',
  );
  expectContains(controlPlane, 'name: ATTESTATION_KEY_ID', 'control-plane attestation settings');
  expectContains(
    controlPlane,
    'value: {{ .Values.controlPlane.attestationKeyId | quote }}',
    'control-plane attestation settings',
  );
  expectContains(controlPlane, 'ATTESTATION_PRIVATE_KEY_PEM', 'control-plane attestation settings');
  expectContains(controlPlane, 'key: private_key_pem', 'control-plane attestation settings');

  for (const deployment of [controlPlane, worker]) {
    expectContains(
      deployment,
      'objectStore.mode must be filesystem or s3',
      'object store mode validation',
    );
    expectContains(deployment, 'objectStore.filesystem.existingClaim', 'shared object storage');
    expectContains(
      deployment,
      'claimName: {{ .Values.objectStore.filesystem.existingClaim }}',
      'shared object storage',
    );
    expectContains(
      deployment,
      'objectStore.filesystem.allowEphemeralMultiReplica',
      'shared object storage',
    );
  }
}

function commandAvailable(command) {
  const probeArgs =
    command === 'helm'
      ? ['version', '--short']
      : command === 'kubectl'
        ? ['version', '--client']
        : ['--version'];
  const result = spawnSync(command, probeArgs, { encoding: 'utf8' });
  return !result.error && result.status === 0;
}

function runCommand(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    input: options.input,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) {
    throw new Error(`${command} could not be executed: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const detail = [result.stdout, result.stderr].filter(Boolean).join('\n').trim();
    throw new Error(`${command} ${args.join(' ')} failed:\n${detail}`);
  }
  return result.stdout;
}

function renderChart() {
  return runCommand('helm', [
    'template',
    'aidevos-smoke',
    chartDirectory,
    '--namespace',
    'aidevos-smoke',
    '--values',
    kindValuesPath,
  ]);
}

function runSelfCheck() {
  verifyChartInputs();
  verifyProviderInvariants(read(providerPath));

  if (!commandAvailable('helm')) {
    const chartTemplates = [
      read(controlPlaneDeploymentPath),
      read(workerDeploymentPath),
      read(networkPolicyPath),
      read(migrationJobPath),
      read(resolve(chartDirectory, 'templates/workspace-pvc.yaml')),
      read(resolve(chartDirectory, 'templates/ingress.yaml')),
    ].join('\n---\n');
    const documents = splitManifestDocuments(chartTemplates);
    assertUniqueManifests(documents);
    assertNetworkPolicyEgressIsolation(documents);
    assertNoRawSecretLiterals(documents);
    assertWorkloadSecurity(documents);
    console.log('[k8s-smoke] SKIP: helm is unavailable; source manifest checks passed.');
    console.log('[k8s-smoke] PASS: Kubernetes and Helm self-check complete.');
    return;
  }

  runCommand('helm', ['lint', '--strict', chartDirectory, '--values', kindValuesPath]);
  verifyRenderedManifests(renderChart());
  console.log('[k8s-smoke] PASS: helm lint and rendered manifest checks complete.');
  console.log('[k8s-smoke] PASS: Kubernetes and Helm self-check complete.');
}

function commandOutput(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8' });
  if (result.error || result.status !== 0) {
    return null;
  }
  return result.stdout.trim();
}

function requireLiveCluster() {
  if (!commandAvailable('kubectl')) {
    throw new Error(
      'kubectl is unavailable. Start a kind cluster for the live smoke, or run `pnpm verify:k8s-smoke -- --self-check`.',
    );
  }

  const context = commandOutput('kubectl', ['config', 'current-context']);
  const clusterInfo = commandOutput('kubectl', ['cluster-info']);
  if (!context || !clusterInfo) {
    throw new Error(
      'kubectl has no active reachable cluster context. Start a kind cluster for the live smoke, or run `pnpm verify:k8s-smoke -- --self-check`.',
    );
  }
  return context;
}

function runLiveSmoke() {
  const context = requireLiveCluster();
  if (!commandAvailable('helm')) {
    throw new Error('helm is required to render manifests for the live Kubernetes smoke.');
  }

  verifyChartInputs();
  verifyProviderInvariants(read(providerPath));
  const rendered = renderChart();
  verifyRenderedManifests(rendered);
  runCommand('kubectl', ['apply', '--dry-run=client', '-f', '-'], { input: rendered });
  runCommand('kubectl', ['apply', '--dry-run=server', '-f', '-'], { input: rendered });
  console.log(`[k8s-smoke] PASS: client/server dry-run checks complete on ${context}.`);
}

function main() {
  const argumentsSet = new Set(process.argv.slice(2));
  if (argumentsSet.has('--self-check') || argumentsSet.has('--dry-run')) {
    runSelfCheck();
    return;
  }
  runLiveSmoke();
}

if (process.argv[1] && resolve(process.argv[1]) === scriptPath) {
  try {
    main();
  } catch (error) {
    console.error(`[k8s-smoke] FAIL: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
