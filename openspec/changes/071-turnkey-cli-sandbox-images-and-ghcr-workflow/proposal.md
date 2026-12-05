# Change 071: Turnkey CLI Sandbox Images, GHCR Release Workflow & Production Compose/Helm Defaults

## Context & Problem Statement
External teams trying to deploy `aidevos-open` via Docker Compose or Helm face four onboarding traps:
1. **No Automated GHCR Image Publishing**: `deploy/k8s/helm/aidevos-open/values.yaml` references `ghcr.io/cmzz/open-aidevos-control-plane` and `ghcr.io/cmzz/open-aidevos-worker`, yet no `.github/workflows/release-images.yml` exists to build and push `control-plane`, `worker`, and hardened `sandbox-node` images to GHCR.
2. **Private Internal Model Aliases & Hardcoded Dev Auth in `docker-compose.yml`**: `docker-compose.yml` hardcodes `AUTH_MODE: dev` instead of `${AUTH_MODE:-dev}`, uses private model aliases (`auto/gpt-6.1-sol`, `auto/gpt-5.6-sol`) instead of standard public defaults (`gpt-5-codex`, `claude-sonnet-4-5`), and omits `OIDC_*` and `VAULT_*` environment variable pass-throughs.
3. **Helm Production `sandboxImage` Missing `git`/`pnpm`**: `deploy/k8s/helm/aidevos-open/values.yaml` defaults `worker.sandboxImage` to bare `node:22-alpine` (which lacks `git`, `pnpm`, and CLI harnesses), whereas `values-kind.yaml` should stay lightweight (`node:22-alpine`) for fast local `kind` smoke tests.
4. **CI Missing GitHub/GitLab/Vault Self-Check**: `.github/workflows/ci.yml` does not yet invoke `node scripts/verify-github-adapter-live.mjs --self-check`.

## Proposed Changes
1. **GHCR Multi-Image Release Workflow (`.github/workflows/release-images.yml`)**:
   - Trigger on version tags (`v*`) and manual `workflow_dispatch` (with optional `tag` input).
   - Use `permissions: { contents: read, packages: write }` and Docker Buildx + `docker/login-action` (`ghcr.io`) + `docker/metadata-action`.
   - Build and push a matrix of 5 images from existing Dockerfiles (`deploy/images/control-plane.Dockerfile`, `deploy/images/worker.Dockerfile`, and `deploy/images/node.Dockerfile` with `INSTALL_CODEX_CLI` / `INSTALL_CLAUDE_CLI` build args):
     - `ghcr.io/${{ github.repository_owner }}/open-aidevos-control-plane`
     - `ghcr.io/${{ github.repository_owner }}/open-aidevos-worker`
     - `ghcr.io/${{ github.repository_owner }}/open-aidevos-sandbox-node`
     - `ghcr.io/${{ github.repository_owner }}/open-aidevos-sandbox-node-codex` (`INSTALL_CODEX_CLI=true`)
     - `ghcr.io/${{ github.repository_owner }}/open-aidevos-sandbox-node-claude` (`INSTALL_CLAUDE_CLI=true`)
2. **CI Self-Check Step (`.github/workflows/ci.yml`)**:
   - Add a `GitHub/GitLab/Vault adapter self-check` step running `node scripts/verify-github-adapter-live.mjs --self-check` in the `verify` job.
3. **External-Ready `docker-compose.yml` & `.env.example`**:
   - Parameterize `AUTH_MODE: ${AUTH_MODE:-dev}` and wire optional `OIDC_ISSUER`, `OIDC_AUDIENCE`, `OIDC_JWKS_URI`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, `OIDC_AUTHORIZATION_ENDPOINT`, `OIDC_TOKEN_ENDPOINT`, `OIDC_REDIRECT_URI`, `OIDC_POST_LOGIN_REDIRECT_URL`, `VAULT_ADDR`, `VAULT_TOKEN`, and `VAULT_NAMESPACE` ONLY into `control-plane` (NEVER into `worker` or task sandboxes!).
   - Replace internal model aliases in `docker-compose.yml` (`auto/gpt-6.1-sol`, `auto/gpt-5.6-sol`) with public defaults (`gpt-5-codex`, `claude-sonnet-4-5`) while preserving env var overrides.
   - Add an optional `sandbox-image` build helper service under `profiles: ["sandbox-build"]` building `deploy/images/node.Dockerfile` with configurable `INSTALL_CODEX_CLI`, `INSTALL_CLAUDE_CLI`, `INSTALL_OPENCODE_CLI` args so external users can run a single `docker compose --profile sandbox-build build` command.
   - Update `.env.example` to document `AUTH_MODE=local|oidc|dev`, `OIDC_*` browser PKCE variables, `VAULT_ADDR`/`VAULT_TOKEN`/`VAULT_NAMESPACE`, and turnkey sandbox build/pull instructions.
4. **Helm Values & Chart Alignment (`deploy/k8s/helm/aidevos-open/values.yaml`, `deploy/k8s/helm/aidevos-open/Chart.yaml`)**:
   - Bump `Chart.yaml` `version` and `appVersion` to `0.3.0`.
   - Align `values.yaml` image tags (`ghcr.io/cmzz/open-aidevos-control-plane:0.3.0`, `ghcr.io/cmzz/open-aidevos-worker:0.3.0`, `worker.sandboxImage: "ghcr.io/cmzz/open-aidevos-sandbox-node:0.3.0"`), keeping `values-kind.yaml` on `node:22-alpine` for lightweight local `kind` smoke testing.
5. **Documentation & Guard Tests (`packages/openspec/src/docs-guard.test.ts`)**:
   - Update the `values.yaml` assertion in `docs-guard.test.ts` to verify `values.yaml` uses `ghcr.io/cmzz/open-aidevos-sandbox-node:0.3.0` while `values-kind.yaml` stays on `node:22-alpine`.
   - Add a guard test asserting `.github/workflows/release-images.yml`, `.github/workflows/ci.yml` (`verify-github-adapter-live.mjs --self-check`), `docker-compose.yml` (no private `auto/gpt-` defaults and zero `VAULT_TOKEN`/`OIDC_CLIENT_SECRET` passed to `worker`), and `.env.example` (`VAULT_ADDR`, `OIDC_TOKEN_ENDPOINT`).

## Target Paths
- `.github/workflows/release-images.yml`
- `.github/workflows/ci.yml`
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
- [ ] `.github/workflows/release-images.yml` builds and pushes `control-plane`, `worker`, `sandbox-node`, `sandbox-node-codex`, and `sandbox-node-claude` to GHCR on `v*` tags and `workflow_dispatch`.
- [ ] `.github/workflows/ci.yml` executes `node scripts/verify-github-adapter-live.mjs --self-check` in `verify`.
- [ ] `docker-compose.yml` passes `AUTH_MODE`, `OIDC_*`, and `VAULT_*` exclusively to `control-plane` (never `worker`), uses public default models (`gpt-5-codex`, `claude-sonnet-4-5`), removes private `auto/gpt-*` defaults, and defines a `sandbox-build` profile service.
- [ ] `.env.example` documents `AUTH_MODE=local|oidc|dev`, browser OIDC PKCE variables, Vault variables, and sandbox image setup.
- [ ] `deploy/k8s/helm/aidevos-open/Chart.yaml` and `values.yaml` align to `0.3.0` GHCR images including `open-aidevos-sandbox-node:0.3.0` (while `values-kind.yaml` retains `node:22-alpine`).
- [ ] `pnpm build`, `pnpm typecheck`, and `pnpm --filter @aidevos-open/openspec test` all pass cleanly.

## Security & Architecture Invariants
- Zero-secret sandbox & worker isolation: `VAULT_TOKEN`, `OIDC_CLIENT_SECRET`, `DATABASE_URL`, and Forge tokens are passed ONLY to `control-plane` in `docker-compose.yml`, never to `worker` or task sandboxes.
- Zero commercialization terms introduced anywhere in docs, workflows, or config.
