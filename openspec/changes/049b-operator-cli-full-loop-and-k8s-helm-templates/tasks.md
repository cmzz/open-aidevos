# Tasks: 049b-operator-cli-full-loop-and-k8s-helm-templates

- [ ] Extend `scripts/aidevos-cli.mjs` with `capacity`, `approve <runId> [--publish] [--comment <text>]`, `reject <runId> <reason...>`, and `dispatch` flags (`--template`, `--backend`, `--model`, `--reviewer-model`), updating `--help`.
- [ ] Add CLI mock-HTTP smoke/contract tests in `packages/openspec/src/cli-smoke.test.ts`.
- [ ] Create all 5 hardened Kubernetes Helm templates under `deploy/k8s/helm/aidevos-open/templates/` (`serviceaccount-rbac.yaml`, `control-plane-deployment.yaml`, `control-plane-service.yaml`, `worker-deployment.yaml`, `networkpolicy-sandbox.yaml`).
- [ ] Add Helm chart security & rendering tests in `packages/sandbox/src/helm-chart.test.ts`.
- [ ] Run `pnpm build`, `pnpm typecheck`, `pnpm --filter @aidevos-open/openspec test`, and `pnpm --filter @aidevos-open/sandbox test`.
