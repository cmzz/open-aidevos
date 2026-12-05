# Change 071: Turnkey CLI Sandbox Images & Production Compose/Helm Defaults

## Context & Problem Statement
External teams deploying `aidevos-open` via Docker Compose or Helm face three onboarding traps (note: `.github/workflows/**` are protected immutable CI paths managed directly by repository maintainers):
1. **Private Internal Model Aliases & Hardcoded Dev Auth in `docker-compose.yml`**: `docker-compose.yml` hardcodes `AUTH_MODE: dev` instead of `${AUTH_MODE:-dev}`, uses private model aliases (`auto/gpt-6.1-sol`, `auto/gpt-5.6-sol`) instead of standard public defaults (`gpt-5-codex`, `claude-sonnet-4-5`), and omits `OIDC_*` and `VAULT_*` environment variable pass-throughs.
2. **Helm Production `sandboxImage` Missing `git`/`pnpm`**: `deploy/k8s/helm/aidevos-open/values.yaml` defaults `worker.sandboxImage` to bare `node:22-alpine` (which lacks `git`, `pnpm`, and CLI harnesses), whereas `values-kind.yaml` should stay lightweight (`node:22-alpine`) for fast local `kind` smoke tests.
3. **Outdated `.env.example` & Chart Version**: `.env.example` does not document `AUTH_MODE=local`, OIDC browser PKCE variables, or Vault KV v2 variables, and `deploy/k8s/helm/aidevos-open/Chart.yaml` is still at `0.2.0`.

## Proposed Changes
1. **External-Ready `docker-compose.yml` & `.env.example`**:
   - Parameterize `AUTH_MODE: ${AUTH_MODE:-dev}` and wire optional `OIDC_ISSUER`, `OIDC_AUDIENCE`, `OIDC_JWKS_URI`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, `OIDC_AUTHORIZATION_ENDPOINT`, `OIDC_TOKEN_ENDPOINT`, `OIDC_REDIRECT_URI`, `OIDC_POST_LOGIN_REDIRECT_URL`, `VAULT_ADDR`, `VAULT_TOKEN`, and `VAULT_NAMESPACE` ONLY into `control-plane` (NEVER into `worker` or task sandboxes!).
   - Replace internal model aliases in `docker-compose.yml` (`auto/gpt-6.1-sol`, `auto/gpt-5.6-sol`) with public defaults (`gpt-5-codex`, `claude-sonnet-4-5`) while preserving env var overrides.
   - Add an optional `sandbox-image` build helper service under `profiles: ["sandbox-build"]` building `deploy/images/node.Dockerfile` with configurable `INSTALL_CODEX_CLI`, `INSTALL_CLAUDE_CLI`, `INSTALL_OPENCODE_CLI` args so external users can run a single `docker compose --profile sandbox-build build` command.
   - Update `.env.example` to document `AUTH_MODE=local|oidc|dev`, `OIDC_*` browser PKCE variables, `VAULT_ADDR`/`VAULT_TOKEN`/`VAULT_NAMESPACE`, and turnkey sandbox build/pull instructions.
2. **Helm Values & Chart Alignment (`deploy/k8s/helm/aidevos-open/values.yaml`, `deploy/k8s/helm/aidevos-open/Chart.yaml`)**:
   - Bump `Chart.yaml` `version` and `appVersion` to `0.3.0`.
   - Align `values.yaml` image tags (`ghcr.io/cmzz/open-aidevos-control-plane:0.3.0`, `ghcr.io/cmzz/open-aidevos-worker:0.3.0`, `worker.sandboxImage: "ghcr.io/cmzz/open-aidevos-sandbox-node:0.3.0"`), keeping `values-kind.yaml` on `node:22-alpine` for lightweight local `kind` smoke testing.
3. **Documentation & Guard Tests (`packages/openspec/src/docs-guard.test.ts`)**:
   - Update the `values.yaml` assertion in `docs-guard.test.ts` to verify `values.yaml` uses `ghcr.io/cmzz/open-aidevos-sandbox-node:0.3.0` while `values-kind.yaml` stays on `node:22-alpine`.
   - Add a guard test asserting `.github/workflows/release-images.yml`, `.github/workflows/ci.yml` (`verify-github-adapter-live.mjs --self-check`), `docker-compose.yml` (no private `auto/gpt-` defaults and zero `VAULT_TOKEN`/`OIDC_CLIENT_SECRET` passed to `worker`), and `.env.example` (`VAULT_ADDR`, `OIDC_TOKEN_ENDPOINT`).

## Target Paths
- `docker-compose.yml`
- `.env.example`
- `deploy/k8s/helm/aidevos-open/values.yaml`
- `deploy/k8s/helm/aidevos-open/Chart.yaml`
- `packages/openspec/src/docs-guard.test.ts`

## Verification
- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/openspec test`

## Acceptance Criteria
- [ ] `docker-compose.yml` passes `AUTH_MODE`, `OIDC_*`, and `VAULT_*` exclusively to `control-plane` (never `worker`), uses public default models (`gpt-5-codex`, `claude-sonnet-4-5`), removes private `auto/gpt-*` defaults, and defines a `sandbox-build` profile service.
- [ ] `.env.example` documents `AUTH_MODE=local|oidc|dev`, browser OIDC PKCE variables, Vault variables, and sandbox image setup.
- [ ] `deploy/k8s/helm/aidevos-open/Chart.yaml` and `values.yaml` align to `0.3.0` GHCR images including `open-aidevos-sandbox-node:0.3.0` (while `values-kind.yaml` retains `node:22-alpine`).
- [ ] `packages/openspec/src/docs-guard.test.ts` verifies the aligned Helm/Compose/workflow invariants and `pnpm build`, `pnpm typecheck`, and `pnpm --filter @aidevos-open/openspec test` all pass cleanly.

## Security & Architecture Invariants
- Zero-secret sandbox & worker isolation: `VAULT_TOKEN`, `OIDC_CLIENT_SECRET`, `DATABASE_URL`, and Forge tokens are passed ONLY to `control-plane` in `docker-compose.yml`, never to `worker` or task sandboxes.
- Zero commercialization terms introduced anywhere in docs, workflows, or config.
