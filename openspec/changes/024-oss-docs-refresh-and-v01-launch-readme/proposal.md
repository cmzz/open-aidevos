# Proposal: Open-Source Product Docs Refresh & v0.1.0 Launch README

## Context
During rapid self-bootstrapping (`010`–`023`), `aidevos-open` added auto-cloned managed Git mirrors, a zero-secret LLM Gateway reverse proxy, multi-backend/model selection (`codex`, `claude-code`, `opencode`, `internal-cli`, `demo`), real-time SSE + live sandbox progress logs, `+ Compile Issue` OpenSpec compiler, `pnpm cli`, 6-gate multi-instance fault certification, Vault Transit KMS, and complete Kubernetes Helm charts — but `README.md`, `docs/adapters.md`, `docs/enterprise.md`, and `docs/operations.md` still reflect early scaffolding and lack visual product screenshots (`docs/assets/*.png` are now staged in the repository).

## Scope & Target Paths
- `README.md`
- `docs/adapters.md`
- `docs/enterprise.md`
- `docs/operations.md`

## Acceptance Criteria
1. `README.md` is refreshed to v0.1.0 launch quality:
   - Embeds the 4 real screenshots staged in `docs/assets/` (`screen1-spec-intake.png`, `screen2-parallel-wave-dispatch.png`, `screen4-evidence-cockpit.png`, `gitea-attested-pr.png`) with clear captions.
   - Highlights the 52.4s local `docker compose up` quickstart (explicitly noting `compose-demo` and host port overrides `POSTGRES_HOST_PORT`, `GITEA_HOST_PORT`, `CONTROL_PLANE_HOST_PORT`), multi-backend/model flexibility (`codex`, `claude-code`, `opencode`, `internal-cli`), `pnpm cli`, and a link to `SECURITY.md`.
   - Preserves strict Apache-2.0 non-commercial positioning (zero SaaS billing or pricing language).
2. `docs/adapters.md` accurately documents:
   - `GitHub`, `GitHub Enterprise (GHE)`, `GitLab`, and `Gitea` adapters + automatic managed bare Git mirror sync (`MIRROR_ROOT`) and `ALLOWED_FORGE_INSTANCES`.
   - Multi-CLI Coder backends (`codex`, `claude-code`, `opencode`, `internal-cli` via `INTERNAL_CLI_CMD`, `demo`) + Screen 2 Backend/Model override + `WORKFLOW.md` & `g1 -> g2` failure feedback injection.
   - Zero-secret LLM Gateway (`deploy/compose/demo-gateway.mjs` reverse proxy supporting OpenAI-compatible & Anthropic-compatible upstreams, keyless host router bridge, and model override).
   - Two-phase Docker & Kubernetes/Kata sandboxes (`--ignore-scripts` hydrate + `:ro` `--network=none` verifier with ephemeral `/tmp/verify-work` build overlay).
3. `docs/enterprise.md` accurately documents OIDC JWKS (`OIDC_JWKS_URI`), Postgres `FORCE ROW LEVEL SECURITY` (`NOBYPASSRLS`), Vault Transit KMS (`ATTESTATION_MODE=kms`), `ObjectStore` (Filesystem + S3 SigV4), `CODEOWNERS` + segregation of duties, and production Helm deployment (`deploy/k8s/helm/aidevos-open`).
4. `docs/operations.md` accurately documents live SSE `/api/v1/events`, live sandbox progress logs (`GET /api/v1/runs/:id/logs`), `/metrics` Prometheus counters, `pnpm cli` subcommands, lease reaper, `/reconcile-publish`, and the 6-gate live multi-instance fault certification command (`pnpm verify:fault-gates-live`).
5. Existing `@aidevos-open/openspec` tests (including `docs-guard.test.ts`) pass cleanly.

## Verification Commands
- `pnpm --filter @aidevos-open/contracts build`
- `pnpm --filter @aidevos-open/openspec build`
- `pnpm --filter @aidevos-open/openspec test`
