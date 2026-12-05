# Tasks for Change 071

- [ ] 1. Update `docker-compose.yml` to parameterize `AUTH_MODE`, wire `OIDC_*` and `VAULT_*` strictly into `control-plane` (never `worker`), replace private `auto/gpt-*` defaults with `gpt-5-codex` / `claude-sonnet-4-5`, and add a `sandbox-build` profile service using `deploy/images/node.Dockerfile`.
- [ ] 2. Update `.env.example` with `AUTH_MODE=local|oidc|dev`, OIDC browser PKCE env vars, Vault KV v2 env vars, and turnkey sandbox build instructions.
- [ ] 3. Align `deploy/k8s/helm/aidevos-open/Chart.yaml` and `deploy/k8s/helm/aidevos-open/values.yaml` to `0.3.0` GHCR images (`open-aidevos-sandbox-node:0.3.0`), keeping `values-kind.yaml` unchanged.
- [ ] 4. Update `packages/openspec/src/docs-guard.test.ts` for the aligned Helm `values.yaml` image and add guard checks for `release-images.yml`, `ci.yml`, `docker-compose.yml`, and `.env.example`.
- [ ] 5. Verify with `pnpm build`, `pnpm typecheck`, and `pnpm --filter @aidevos-open/openspec test`.
