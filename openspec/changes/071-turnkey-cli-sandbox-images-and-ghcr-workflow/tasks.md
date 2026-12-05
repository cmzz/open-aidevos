# Tasks for Change 071

- [ ] 1. Create `.github/workflows/release-images.yml` to build and push `open-aidevos-control-plane`, `open-aidevos-worker`, `open-aidevos-sandbox-node`, `open-aidevos-sandbox-node-codex`, and `open-aidevos-sandbox-node-claude` to GHCR on `v*` tags and `workflow_dispatch`.
- [ ] 2. Add `node scripts/verify-github-adapter-live.mjs --self-check` to the `verify` job in `.github/workflows/ci.yml`.
- [ ] 3. Update `docker-compose.yml` to parameterize `AUTH_MODE`, wire `OIDC_*` and `VAULT_*` strictly into `control-plane` (never `worker`), replace private `auto/gpt-*` defaults with `gpt-5-codex` / `claude-sonnet-4-5`, and add a `sandbox-build` profile service using `deploy/images/node.Dockerfile`.
- [ ] 4. Update `.env.example` with `AUTH_MODE=local|oidc|dev`, OIDC browser PKCE env vars, Vault KV v2 env vars, and turnkey sandbox build instructions.
- [ ] 5. Align `deploy/k8s/helm/aidevos-open/Chart.yaml` and `deploy/k8s/helm/aidevos-open/values.yaml` to `0.3.0` GHCR images (`open-aidevos-sandbox-node:0.3.0`), keeping `values-kind.yaml` unchanged.
- [ ] 6. Update `packages/openspec/src/docs-guard.test.ts` for the aligned Helm `values.yaml` image and add guard checks for `release-images.yml`, `ci.yml`, `docker-compose.yml`, and `.env.example`.
- [ ] 7. Verify with `pnpm build`, `pnpm typecheck`, and `pnpm --filter @aidevos-open/openspec test`.
