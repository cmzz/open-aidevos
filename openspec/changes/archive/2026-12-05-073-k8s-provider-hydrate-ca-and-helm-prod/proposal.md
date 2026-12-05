# Change 073: Production Kubernetes Sandbox Provider (In-Cluster CA, Phase-1 Hydrate, CA ConfigMap) & Complete Helm Chart

## Context & Problem Statement
Running `aidevos-open` in production Kubernetes clusters requires four missing K8s/Helm primitives:
1. **In-Cluster CA Verification in `K8sHttpApiTransport`**: `K8sHttpApiTransport` reads the ServiceAccount token but ignores `/var/run/secrets/kubernetes.io/serviceaccount/ca.crt`, causing TLS certificate verification failures against in-cluster `https://kubernetes.default.svc` endpoints signed by the cluster's private CA.
2. **Unmounted Enterprise CA ConfigMap in Sandbox Jobs**: `worker-deployment.yaml` exports `LLM_GATEWAY_CA_CONFIG_MAP`, yet `buildKubernetesSandboxJobManifest` never mounts that ConfigMap into sandbox Jobs or sets `NODE_EXTRA_CA_CERTS` / `LLM_GATEWAY_CA_BUNDLE`.
3. **No-Op `KubernetesJobSandboxProvider.hydrate()`**: `hydrate()` only hashes inputs instead of optionally launching a real Phase-1 Kubernetes dependency-hydration Job when `ENABLE_CONTAINER_HYDRATE=true`.
4. **Incomplete Production Helm Templates**: `control-plane-deployment.yaml` and `worker-deployment.yaml` enforce `readOnlyRootFilesystem: true` without a writable `/var/lib/aidevos` mount, omit optional S3 / OIDC browser / Vault env bindings, and lack templates for DB migrations (`migration-job.yaml`), workspace PVC (`workspace-pvc.yaml`), and `Ingress` (`ingress.yaml`).

## Proposed Changes
1. **In-Cluster CA Trust & CA ConfigMap Mounting (`packages/sandbox/src/k8s-provider.ts`)**:
   - Export `IN_CLUSTER_SERVICE_ACCOUNT_CA_PATH = '/var/run/secrets/kubernetes.io/serviceaccount/ca.crt'` and `readServiceAccountCaCert()`.
   - Add `caCertPem?: string` and `serviceAccountCaPath?: string` to `K8sHttpApiTransportOptions`. When `apiServerUrl` uses `https://`, no custom `fetchImpl` is passed, and a CA PEM is provided or present on disk, use a Node `node:https` CA-verified fetch wrapper (`createCaAwareHttpsFetch(caCertPem)`) with strict TLS verification (`rejectUnauthorized: true`) and zero insecure TLS bypasses.
   - Extend `buildKubernetesSandboxJobManifest` and `KubernetesJobSandboxProvider` with optional `caBundleConfigMap?: string` (defaulting to `process.env.LLM_GATEWAY_CA_CONFIG_MAP`). When non-empty, mount ConfigMap `corp-ca` (`optional: true`, read-only) at `/etc/ssl/corp-ca` and expose `LLM_GATEWAY_CA_BUNDLE=/etc/ssl/corp-ca/ca.crt` and `NODE_EXTRA_CA_CERTS=/etc/ssl/corp-ca/ca.crt` inside the sandbox container.
2. **Real Phase-1 Kubernetes `hydrate()` Job (`packages/sandbox/src/k8s-provider.ts`)**:
   - Add `enableContainerHydrate?: boolean` to `KubernetesJobSandboxProvider` options (defaulting to `process.env.ENABLE_CONTAINER_HYDRATE === 'true'`).
   - When `enableContainerHydrate` is true and `workspacePvcName` + `workspaceRoot` are configured, `hydrate()` creates a Phase-1 Kubernetes Job labeled `aidevos-open.phase: 'hydrate'` with writable workspace subPath, running a locked offline-safe install (`pnpm install --frozen-lockfile --ignore-scripts` if `pnpm-lock.yaml` exists, else `npm ci --ignore-scripts` if `package-lock.json` exists), waits via `transport.waitJob()`, fails closed on non-zero exit code, and always deletes the hydrate Job in `finally`.
   - When `enableContainerHydrate` is false, preserve existing deterministic digest behavior so existing tests remain fast and backwards-compatible.
3. **Production Helm Chart Templates (`deploy/k8s/helm/aidevos-open/`)**:
   - Extend `values.yaml` with `migrations.enabled`, `persistence.workspacePvc`, `ingress`, `objectStore` (`mode: filesystem | s3`), `controlPlane.oidcBrowser`, and `controlPlane.vault` (preserving `0.3.0` GHCR image tags including `open-aidevos-sandbox-node:0.3.0`).
   - Update `templates/control-plane-deployment.yaml` to mount a writable `emptyDir` at `/var/lib/aidevos` (plus `OBJECT_STORE_ROOT` / `MIRROR_ROOT`) and conditionally bind `OIDC_*` browser PKCE, `VAULT_*`, and S3 `OBJECT_STORE_*` env vars.
   - Update `templates/worker-deployment.yaml` to mount a writable `emptyDir` at `/var/lib/aidevos` (for worker-local mirror sync) and conditionally bind S3 `OBJECT_STORE_*` env vars (strictly never binding `DATABASE_URL`, `VAULT_TOKEN`, or `OIDC_CLIENT_SECRET`).
   - Add `templates/migration-job.yaml` (Helm `pre-install,pre-upgrade` hook Job running `node packages/db/dist/migrate.js` with `runAsNonRoot: true`, `CapDrop: ALL`), `templates/workspace-pvc.yaml`, and `templates/ingress.yaml`.
4. **Tests (`packages/sandbox/src/k8s-provider.test.ts`, `packages/sandbox/src/helm-chart.test.ts`, `scripts/verify-k8s-kind-smoke.mjs`, `packages/openspec/src/docs-guard.test.ts`)**:
   - Update `scripts/verify-k8s-kind-smoke.mjs` (`verifyChartInputs`) to expect `Chart.yaml` version `0.3.0` and `values.yaml` `worker.sandboxImage` `'ghcr.io/cmzz/open-aidevos-sandbox-node:0.3.0'` (while keeping `values-kind.yaml` on `'node:22-alpine'`), and verify the new templates in `packages/sandbox/src/helm-chart.test.ts` (including rendering with `ingress.enabled=true` and `persistence.workspacePvc.create=true`).
   - Add unit tests in `k8s-provider.test.ts` verifying:
     - `K8sHttpApiTransport` loads `caCertPem` / `serviceAccountCaPath` and verifies HTTPS against a local self-signed TLS server using the provided CA cert (rejecting without the CA cert!).
     - `buildKubernetesSandboxJobManifest` mounts `corp-ca` ConfigMap and sets `NODE_EXTRA_CA_CERTS` + `LLM_GATEWAY_CA_BUNDLE` when `caBundleConfigMap` is configured.
     - `KubernetesJobSandboxProvider.hydrate()` launches and cleans up a Phase-1 Job when `enableContainerHydrate: true` and fails closed on non-zero exit code.
   - Add guard assertions in `packages/openspec/src/docs-guard.test.ts` checking the new Helm templates exist and `worker-deployment.yaml` never references `DATABASE_URL`, `VAULT_TOKEN`, or `OIDC_CLIENT_SECRET`.

## Target Paths
- `packages/sandbox/src/k8s-provider.ts`
- `packages/sandbox/src/k8s-provider.test.ts`
- `packages/sandbox/src/helm-chart.test.ts`
- `scripts/verify-k8s-kind-smoke.mjs`
- `deploy/k8s/helm/aidevos-open/values.yaml`
- `deploy/k8s/helm/aidevos-open/templates/control-plane-deployment.yaml`
- `deploy/k8s/helm/aidevos-open/templates/worker-deployment.yaml`
- `deploy/k8s/helm/aidevos-open/templates/migration-job.yaml`
- `deploy/k8s/helm/aidevos-open/templates/workspace-pvc.yaml`
- `deploy/k8s/helm/aidevos-open/templates/ingress.yaml`
- `packages/openspec/src/docs-guard.test.ts`

## Verification
- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/sandbox test`
- `pnpm --filter @aidevos-open/openspec test`
- `node scripts/verify-k8s-kind-smoke.mjs --self-check`

## Acceptance Criteria
- [ ] `K8sHttpApiTransport` loads `/var/run/secrets/kubernetes.io/serviceaccount/ca.crt` (or explicit `caCertPem`) and verifies in-cluster HTTPS requests strictly (`rejectUnauthorized: true`) without insecure TLS bypasses.
- [ ] `buildKubernetesSandboxJobManifest` mounts `caBundleConfigMap` read-only at `/etc/ssl/corp-ca` and sets `LLM_GATEWAY_CA_BUNDLE` + `NODE_EXTRA_CA_CERTS` when configured, while keeping `automountServiceAccountToken: false` and `filterSandboxEnv` intact.
- [ ] `KubernetesJobSandboxProvider.hydrate()` launches, waits for, and deletes a Phase-1 Kubernetes Job when `enableContainerHydrate: true`, failing closed on non-zero exit code.
- [ ] Helm chart adds `migration-job.yaml`, `workspace-pvc.yaml`, and `ingress.yaml`, mounts writable `/var/lib/aidevos` in control-plane and worker deployments, and strictly isolates secrets (`DATABASE_URL`, `VAULT_TOKEN`, `OIDC_CLIENT_SECRET` never present in `worker-deployment.yaml`).
- [ ] `pnpm build`, `pnpm typecheck`, `pnpm --filter @aidevos-open/sandbox test`, and `pnpm --filter @aidevos-open/openspec test` all pass cleanly.

## Security & Architecture Invariants
- Zero-secret sandbox & worker isolation: task sandboxes retain `automountServiceAccountToken: false`, `runAsNonRoot: true`, `uid=10001`, `CapDrop=ALL`, and never receive DB/Vault/OIDC/Forge write secrets.
- TLS verification is strictly fail-closed (`rejectUnauthorized: true`).
