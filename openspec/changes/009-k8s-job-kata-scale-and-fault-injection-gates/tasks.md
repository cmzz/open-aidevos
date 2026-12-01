# Tasks

- [x] Implement `KubernetesJobSandboxProvider` and `buildKubernetesSandboxJobManifest()` in `packages/sandbox/src/k8s-provider.ts` + tests.
- [x] Implement `EcdsaKmsAttestor` with `keyId` rotation & revocation in `packages/evidence/src/kms-attestor.ts` + tests.
- [x] Add multi-language non-root sandbox Dockerfiles (`python`, `go`, `jvm`) and Helm chart under `deploy/k8s/helm/aidevos-open/`.
- [x] Implement 5-scenario Codex Fault-Injection & 100-concurrency soak suite in `apps/control-plane/src/fault-injection-gates.test.ts`.
- [x] Verify with `pnpm build && pnpm typecheck && pnpm test && pnpm verify:live`.
