# Tasks: 054-helm-unification-and-k8s-provider-handoff

- [ ] Delete the 5 legacy duplicate Helm templates (`control-plane.yaml`, `worker.yaml`, `service.yaml`, `rbac.yaml`, `network-policy.yaml`) under `deploy/k8s/helm/aidevos-open/templates/`.
- [ ] Parameterize `pdb.yaml`, align `Chart.yaml` (`0.2.0`), update `values.yaml`, `control-plane-deployment.yaml`, `worker-deployment.yaml`, `networkpolicy-sandbox.yaml`, and add `values-kind.yaml`.
- [ ] Upgrade `packages/sandbox/src/k8s-provider.ts` with dual NetworkPolicy labels (`aidevos.io/role` + `app.kubernetes.io/component`), fail-closed PVC `subPath` workspace handoff, `512Mi` tmp emptyDir, exact `attemptKey` annotation round-trip, in-cluster SA token loading, `DeadlineExceeded` `timedOut`, and real container exit codes.
- [ ] Extend `packages/sandbox/src/helm-chart.test.ts` (zero duplicate `(kind, metadata.name)` + `helm lint --strict` + `values-kind.yaml`) and `packages/sandbox/src/k8s-provider.test.ts`.
- [ ] Run `pnpm build`, `pnpm typecheck`, and `pnpm --filter @aidevos-open/sandbox test`.
