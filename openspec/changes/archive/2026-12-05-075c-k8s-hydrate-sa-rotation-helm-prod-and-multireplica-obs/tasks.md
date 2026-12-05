# Tasks for Change 075c

- [ ] 1. Update `KubernetesJobSandboxProvider.hydrate()` to label Jobs/Pods with `aidevos.io/role: hydrate` and update `K8sHttpApiTransport` to dynamically reload rotated ServiceAccount tokens (TTL + single 401 retry) in `packages/sandbox/src/k8s-provider.ts`, with unit tests in `packages/sandbox/src/k8s-provider.test.ts`.
- [ ] 2. Harden Helm templates (`Chart.yaml`, `values.yaml`, `networkpolicy-sandbox.yaml`, `migration-job.yaml`, `control-plane-deployment.yaml`, `worker-deployment.yaml`) with `sandbox-hydrate-mirrors-only`, `worker.enableContainerHydrate`/`hydrateRegistries`, `secrets.postgresMigrationSecretName`, `ATTESTATION_KEY_ID` + non-Vault KMS private key injection, `0.3.1` CLI-ready default sandbox image, and shared PVC / multi-replica storage validation.
- [ ] 3. Update `packages/sandbox/src/helm-chart.test.ts` and `scripts/verify-k8s-kind-smoke.mjs` for `0.3.1` parity and new Helm/K8s assertions.
- [ ] 4. Verify with `pnpm build`, `pnpm typecheck`, `pnpm --filter @aidevos-open/sandbox test`, and `node scripts/verify-k8s-kind-smoke.mjs --self-check`.
