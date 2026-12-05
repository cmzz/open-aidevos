# Change 075c: K8s Hydrate NetworkPolicy, SA Token Rotation & Production Helm Chart Hardening

## Context & Problem Statement
Dual-engine Carbon Review of `v0.3.0` (`d711e14..ad569ec`) identified 4 critical Kubernetes and Helm production defects:
1. **K8s Hydrate Job Blocked by Agent NetworkPolicy (`packages/sandbox/src/k8s-provider.ts:401-443`, `deploy/k8s/helm/aidevos-open/templates/networkpolicy-sandbox.yaml`, `worker-deployment.yaml`, `values.yaml`)**: `KubernetesJobSandboxProvider.hydrate()` retains `aidevos.io/role: agent` on the hydrate Pod template, which matches `sandbox-agent-gateway-only` and blocks all egress to package registries/mirrors; meanwhile Helm omits `ENABLE_CONTAINER_HYDRATE` and `HYDRATE_REGISTRIES`.
2. **K8s ServiceAccount Token 1-Hour Rotation Crash (`packages/sandbox/src/k8s-provider.ts:669-674`)**: `K8sHttpApiTransport` reads `/var/run/secrets/kubernetes.io/serviceaccount/token` once in its constructor and caches it permanently, causing all sandbox Job API calls to fail with HTTP `401 Unauthorized` after 1-hour projected `BoundServiceAccountTokenVolume` rotation on Kubernetes 1.24+.
3. **Helm Migration Hook Runs DDL as Restricted Runtime Role (`deploy/k8s/helm/aidevos-open/templates/migration-job.yaml:40-46`, `values.yaml`)**: `migration-job.yaml` reads `secrets.postgresSecretName` (the least-privileged `aidevos_app` `NOSUPERUSER NOBYPASSRLS` runtime account), which cannot execute schema DDL (`CREATE TABLE` / `ENABLE ROW LEVEL SECURITY`).
4. **Helm Production Defaults & Attestation/Storage Gaps (`deploy/k8s/helm/aidevos-open/values.yaml`, `control-plane-deployment.yaml`, `worker-deployment.yaml`, `Chart.yaml`, `scripts/verify-k8s-kind-smoke.mjs`, `packages/sandbox/src/helm-chart.test.ts`)**:
   - Default `worker.sandboxImage` points to base `open-aidevos-sandbox-node:0.3.0` without built-in coding CLIs (should default to a CLI-ready image tag `open-aidevos-sandbox-node-codex:0.3.1` and bump chart/appVersion/images cleanly for `0.3.1`).
   - Default `attestationMode: kms` omits `ATTESTATION_KEY_ID` and (when `vault.enabled: false`) omits `ATTESTATION_PRIVATE_KEY_PEM`.
   - Multi-replica `objectStore.mode: filesystem` uses pod-local `emptyDir` instead of sharing a PVC (or requiring `objectStore.filesystem.existingClaim` / `s3` mode when `replicas > 1`).

## Proposed Changes
1. **K8s Hydrate Role & Dynamic ServiceAccount Token Reload (`packages/sandbox/src/k8s-provider.ts`, `packages/sandbox/src/k8s-provider.test.ts`)**:
   - In `KubernetesJobSandboxProvider.hydrate()`, explicitly set `aidevos.io/role: hydrate` on both `manifest.metadata.labels` and `manifest.spec.template.metadata.labels` (replacing `agent`) so hydrate Jobs are governed exclusively by the hydrate NetworkPolicy.
   - In `K8sHttpApiTransport`, when neither `options.bearerToken` nor `K8S_BEARER_TOKEN` is statically supplied, reload the ServiceAccount token from `serviceAccountTokenPath` with a short TTL (e.g. 60 seconds) and force an immediate reload + single retry on HTTP `401` responses from the Kubernetes API server.
   - Add unit tests in `packages/sandbox/src/k8s-provider.test.ts` verifying `aidevos.io/role: hydrate` on hydrate Job/Pod labels and verifying token reload after file rotation / HTTP 401 retry.
2. **Helm Chart Production Hardening (`deploy/k8s/helm/aidevos-open/Chart.yaml`, `values.yaml`, `templates/networkpolicy-sandbox.yaml`, `templates/migration-job.yaml`, `templates/control-plane-deployment.yaml`, `templates/worker-deployment.yaml`)**:
   - Bump `Chart.yaml` (`version: 0.3.1`, `appVersion: "0.3.1"`) and update image tags in `values.yaml` to `0.3.1`, defaulting `worker.sandboxImage` to `"ghcr.io/cmzz/open-aidevos-sandbox-node-codex:0.3.1"`.
   - Add `sandbox-hydrate-mirrors-only` NetworkPolicy in `templates/networkpolicy-sandbox.yaml` matching `aidevos.io/role: hydrate`, permitting DNS (`kube-dns` TCP/UDP 53) and configured package mirror egress (`networkPolicy.hydrateMirrorNamespace` + `networkPolicy.hydrateMirrorPodSelector` + ports `443`/`4873`/`8080`, or optional `networkPolicy.hydrateMirrorCidrs`), with `ingress: []`.
   - Expose `worker.enableContainerHydrate` (default `true`) -> `ENABLE_CONTAINER_HYDRATE` and `worker.hydrateRegistries` (list joined by `,`) -> `HYDRATE_REGISTRIES` in `values.yaml` and `templates/worker-deployment.yaml`.
   - Add `secrets.postgresMigrationSecretName` (default `"aidevos-open-pg-migrator"`) in `values.yaml` and bind `templates/migration-job.yaml` exclusively to `secrets.postgresMigrationSecretName` (keeping `control-plane-deployment.yaml` bound to least-privileged `secrets.postgresSecretName`).
   - Add `controlPlane.attestationKeyId` (default `"prod-v1"`) -> `ATTESTATION_KEY_ID` in `control-plane-deployment.yaml`; in `attestationMode: kms`, inject `ATTESTATION_PRIVATE_KEY_PEM` (optional secret key `private_key_pem`) when `controlPlane.vault.enabled` is `false` so non-Vault KMS/ECDSA deployments can sign attestations.
   - Add `objectStore.filesystem.existingClaim` (default `""`) in `values.yaml`: when `objectStore.mode == "filesystem"` and `existingClaim` is set, mount that shared RWX PVC at `/var/lib/aidevos` on both `control-plane` and `worker`; if `objectStore.mode == "filesystem"` with `existingClaim == ""` and `(controlPlane.replicas > 1 || worker.replicas > 1)`, keep single-pod dev usable (e.g. via `objectStore.filesystem.allowEphemeralMultiReplica` override or default `objectStore.mode: s3` / clear chart validation). Specifically: set `objectStore.filesystem.existingClaim: "aidevos-open-objects"` in `values.yaml` (or mount `persistentVolumeClaim` when `existingClaim` is non-empty and fail template rendering if `mode == "filesystem"` with empty `existingClaim` and multi-replica unless `allowEphemeralMultiReplica: true`).
3. **Helm Chart Tests & Kind Smoke Script Parity (`packages/sandbox/src/helm-chart.test.ts`, `scripts/verify-k8s-kind-smoke.mjs`)**:
   - Update `packages/sandbox/src/helm-chart.test.ts` and `scripts/verify-k8s-kind-smoke.mjs` to assert `0.3.1` parity, `sandbox-hydrate-mirrors-only` NetworkPolicy (`aidevos.io/role: hydrate`), `postgresMigrationSecretName` separation, `ENABLE_CONTAINER_HYDRATE` & `HYDRATE_REGISTRIES`, `ATTESTATION_KEY_ID`, `open-aidevos-sandbox-node-codex:0.3.1`, and shared PVC / S3 validation.

## Target Paths
- `packages/sandbox/src/k8s-provider.ts`
- `packages/sandbox/src/k8s-provider.test.ts`
- `packages/sandbox/src/helm-chart.test.ts`
- `deploy/k8s/helm/aidevos-open/Chart.yaml`
- `deploy/k8s/helm/aidevos-open/values.yaml`
- `deploy/k8s/helm/aidevos-open/templates/networkpolicy-sandbox.yaml`
- `deploy/k8s/helm/aidevos-open/templates/migration-job.yaml`
- `deploy/k8s/helm/aidevos-open/templates/control-plane-deployment.yaml`
- `deploy/k8s/helm/aidevos-open/templates/worker-deployment.yaml`
- `scripts/verify-k8s-kind-smoke.mjs`

## Verification
- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/sandbox test`
- `node scripts/verify-k8s-kind-smoke.mjs --self-check`

## Acceptance Criteria
- [ ] `KubernetesJobSandboxProvider.hydrate()` labels Job and Pod templates with `aidevos.io/role: hydrate`, and `networkpolicy-sandbox.yaml` defines `sandbox-hydrate-mirrors-only` restricting hydrate egress to DNS and configured package mirrors.
- [ ] `K8sHttpApiTransport` reloads rotated ServiceAccount tokens from disk (TTL + retry on HTTP 401) and unit tests verify rotation recovery.
- [ ] `migration-job.yaml` uses `secrets.postgresMigrationSecretName` separate from runtime `secrets.postgresSecretName`.
- [ ] Helm chart exposes `worker.enableContainerHydrate`, `worker.hydrateRegistries`, `controlPlane.attestationKeyId`, non-Vault KMS `ATTESTATION_PRIVATE_KEY_PEM`, CLI-capable default `worker.sandboxImage` (`open-aidevos-sandbox-node-codex:0.3.1`), and shared PVC / S3 object store guard for multi-replica deployments.
- [ ] `pnpm build`, `pnpm typecheck`, `pnpm --filter @aidevos-open/sandbox test`, and `node scripts/verify-k8s-kind-smoke.mjs --self-check` all pass cleanly.

## Security & Architecture Invariants
- Zero-secret sandbox invariant preserved: hydrate Pods never receive DB credentials, Forge write tokens, or worker ServiceAccount tokens (`automountServiceAccountToken: false`), and verifier Pods remain `egress: []` deny-all.
- Least-privilege DB separation enforced in Helm: `control-plane` runs strictly with `postgresSecretName` (`NOSUPERUSER NOBYPASSRLS`) while schema DDL runs exclusively in the `pre-install`/`pre-upgrade` migration Job with `postgresMigrationSecretName`.
