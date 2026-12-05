# Tasks for Change 075b3d

- [ ] 1. Update `assertNetworkPolicies` in `scripts/verify-k8s-kind-smoke.mjs` so `hydratePolicy` checks work on both `helm template`-rendered YAML and raw fallback templates while still asserting raw template parameterization (`hydrateMirrorNamespace`, `hydrateMirrorPodSelector`, `hydrateMirrorCidrs`) on `deploy/k8s/helm/aidevos-open/templates/networkpolicy-sandbox.yaml`.
- [ ] 2. Run `pnpm build`, `pnpm typecheck`, `pnpm --filter @aidevos-open/sandbox test`, and `node scripts/verify-k8s-kind-smoke.mjs --self-check` (and update `packages/sandbox/src/helm-chart.test.ts` if needed to assert rendered-output parity).
