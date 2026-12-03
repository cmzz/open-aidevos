# OpenSpec Change: 054-helm-unification-and-k8s-provider-handoff

## Why

Our Platform & K8s Readiness Audit discovered two blocking Kubernetes deployment defects:

1. **Duplicate colliding Helm templates**: `deploy/k8s/helm/aidevos-open/templates/` currently contains 11 templates (5 legacy files from Wave 3 colliding with 5 hardened templates from `049b`), emitting duplicate `Deployment`, `Service`, `Role`, and `NetworkPolicy` objects that cause `helm install` to fail. Furthermore, `corp-ca` ConfigMap is non-optional, `attestationMode: hmac` is unwired, `runtimeClassName` cannot be omitted for `kind`/`k3s`, and `worker-deployment.yaml` lacks shared workspace PVC & `SANDBOX_IMAGE` wiring.
2. **Incomplete Kubernetes Job sandbox provider (`packages/sandbox/src/k8s-provider.ts`)**:
   - Workspace volume is hardcoded to an empty `emptyDir: {}`, ignoring `input.input` (`BlobRef`), and `tmp` `emptyDir` is only `128Mi` (too small for `:ro` verifier overlay).
   - NetworkPolicy matches `aidevos.io/role: agent | verifier`, whereas `k8s-provider.ts` only emits `app.kubernetes.io/component: sandbox-agent | sandbox-verifier` (0 pods matched — fail-open!).
   - `K8sHttpApiTransport` never loads the in-cluster ServiceAccount token (`/var/run/secrets/kubernetes.io/serviceaccount/token`), `listJobs()` emits a truncated `attemptKey` breaking orphan reaping, `timedOut` is hardcoded `false` instead of inspecting `DeadlineExceeded`, and container `terminated.exitCode` is not read.

## What Changes

1. **Unify & Harden Helm Chart (`deploy/k8s/helm/aidevos-open/`)**:
   - Delete the 5 legacy duplicate template files (`control-plane.yaml`, `worker.yaml`, `service.yaml`, `rbac.yaml`, `network-policy.yaml`).
   - Parameterize `templates/pdb.yaml` with `{{ .Release.Name }}`.
   - Update `Chart.yaml` (`version: 0.2.0`, `appVersion: "0.2.0"`) and `values.yaml` (add `sandboxImage`, `workspacePvcName`, optional `runtimeClassName`, `networkPolicy.gatewayNamespace`, `networkPolicy.gatewayPodSelector`, `attestationMode: hmac | kms`).
   - Update `templates/control-plane-deployment.yaml`, `templates/worker-deployment.yaml`, and `templates/networkpolicy-sandbox.yaml` to mark `corp-ca` `optional: true`, wire `hmac`/`kms` attestation env cleanly, omit `K8S_RUNTIME_CLASS` when empty, wire `SANDBOX_IMAGE` + `K8S_SANDBOX_WORKSPACE_PVC` + `SANDBOX_WORKSPACE_ROOT` + PVC volume mount on worker, and parameterize agent gateway egress namespace/selector.
   - Add `deploy/k8s/helm/aidevos-open/values-kind.yaml` ready for local `kind`/`k3s` clusters (single replica, `authMode: dev`, `attestationMode: hmac`, `runtimeClassName: ""`).
2. **Harden `KubernetesJobSandboxProvider` (`packages/sandbox/src/k8s-provider.ts`)**:
   - Emit **both** `app.kubernetes.io/component: sandbox-{agent,verifier}` AND `aidevos.io/role: {agent,verifier}` labels on Job and Pod templates so NetworkPolicy matches 100% of sandbox pods.
   - Support shared PVC `subPath` workspace volume handoff (`workspacePvcName` + `workspaceRoot`) deriving the relative `subPath` from `input.input.uri` (rejecting path traversal fail-closed!), with `readOnly: true` for verifiers/read-only workspaces, and raise `tmp` `emptyDir.sizeLimit` to `512Mi`.
   - Store full `attemptKey` in `metadata.annotations['aidevos-open.attempt_key']` and read it back in `listJobs()` / `listManaged()` so `reapOrphanSandboxes` never kills active jobs.
   - Auto-load in-cluster `/var/run/secrets/kubernetes.io/serviceaccount/token` when no explicit `bearerToken` is passed, inspect `DeadlineExceeded` condition to report `timedOut: true`, and extract real container `terminated.exitCode` when available.
3. **Comprehensive Tests (`packages/sandbox/src/helm-chart.test.ts` and `packages/sandbox/src/k8s-provider.test.ts`)**:
   - In `helm-chart.test.ts`: assert all 5 legacy duplicate files are removed, parse every rendered YAML document from `helm template` (for both default `values.yaml` and `values-kind.yaml`) asserting **0 duplicate `(kind, metadata.name)` resources**, and run `helm lint --strict` when `helm` is installed.
   - In `k8s-provider.test.ts`: test dual NetworkPolicy labels, PVC `subPath` handoff & path-traversal fail-closed rejection, `attemptKey` round-trip in `listManaged()`, `DeadlineExceeded` `timedOut: true`, and `terminated.exitCode` extraction.

## Acceptance Criteria

1. `deploy/k8s/helm/aidevos-open/templates/` contains zero duplicate resource definitions; `helm lint --strict` and `helm template` pass cleanly for both default values and `values-kind.yaml`.
2. `KubernetesJobSandboxProvider` emits dual NetworkPolicy labels (`aidevos.io/role` + `app.kubernetes.io/component`), supports fail-closed PVC `subPath` workspace handoff, preserves exact `attemptKey` across `listManaged()`, reads in-cluster SA token, and reports real `timedOut` (`DeadlineExceeded`) and container exit codes.
3. `pnpm build`, `pnpm typecheck`, and `pnpm --filter @aidevos-open/sandbox test` all pass cleanly.

## Target Paths

- `deploy/k8s/helm/aidevos-open/Chart.yaml`
- `deploy/k8s/helm/aidevos-open/values.yaml`
- `deploy/k8s/helm/aidevos-open/values-kind.yaml` (new)
- `deploy/k8s/helm/aidevos-open/templates/pdb.yaml`
- `deploy/k8s/helm/aidevos-open/templates/control-plane-deployment.yaml`
- `deploy/k8s/helm/aidevos-open/templates/worker-deployment.yaml`
- `deploy/k8s/helm/aidevos-open/templates/networkpolicy-sandbox.yaml`
- `deploy/k8s/helm/aidevos-open/templates/control-plane.yaml`
- `deploy/k8s/helm/aidevos-open/templates/worker.yaml`
- `deploy/k8s/helm/aidevos-open/templates/service.yaml`
- `deploy/k8s/helm/aidevos-open/templates/rbac.yaml`
- `deploy/k8s/helm/aidevos-open/templates/network-policy.yaml`
- `packages/sandbox/src/k8s-provider.ts`
- `packages/sandbox/src/k8s-provider.test.ts`
- `packages/sandbox/src/helm-chart.test.ts`

## Verification Commands

- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/sandbox test`
