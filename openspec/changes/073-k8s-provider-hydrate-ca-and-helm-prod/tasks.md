# Tasks for Change 073

- [ ] 1. Add `IN_CLUSTER_SERVICE_ACCOUNT_CA_PATH`, `readServiceAccountCaCert()`, and CA-verified HTTPS transport support (`rejectUnauthorized: true`) to `K8sHttpApiTransport` in `packages/sandbox/src/k8s-provider.ts`.
- [ ] 2. Add `caBundleConfigMap` read-only volume mount (`/etc/ssl/corp-ca`) and `LLM_GATEWAY_CA_BUNDLE`/`NODE_EXTRA_CA_CERTS` env injection to `buildKubernetesSandboxJobManifest()` and `KubernetesJobSandboxProvider` in `packages/sandbox/src/k8s-provider.ts`.
- [ ] 3. Implement real Phase-1 dependency-hydration Job execution and `finally` cleanup in `KubernetesJobSandboxProvider.hydrate()` when `enableContainerHydrate` is enabled.
- [ ] 4. Add `migration-job.yaml`, `workspace-pvc.yaml`, and `ingress.yaml` templates and update `values.yaml`, `control-plane-deployment.yaml`, and `worker-deployment.yaml` (writable `/var/lib/aidevos`, optional S3/OIDC/Vault bindings with strict worker secret isolation) in `deploy/k8s/helm/aidevos-open/`.
- [ ] 5. Update `scripts/verify-k8s-kind-smoke.mjs` (`Chart.yaml` `0.3.0` and `values.yaml` `ghcr.io/cmzz/open-aidevos-sandbox-node:0.3.0` while keeping `values-kind.yaml` on `node:22-alpine`) and `packages/sandbox/src/helm-chart.test.ts`, plus add unit tests in `packages/sandbox/src/k8s-provider.test.ts` and guard assertions in `packages/openspec/src/docs-guard.test.ts`.
- [ ] 6. Verify with `pnpm build`, `pnpm typecheck`, `pnpm --filter @aidevos-open/sandbox test`, `pnpm --filter @aidevos-open/openspec test`, and `node scripts/verify-k8s-kind-smoke.mjs --self-check`.
