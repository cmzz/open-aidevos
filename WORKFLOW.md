# WORKFLOW.md — In-Repo Delivery Policy for `aidevos-open`

This repository dogfoods `aidevos-open` using Repo-Native OpenSpec (`openspec/changes/*`).

## Mandatory Guardrails
1. **Zero Commercialization**: Never introduce SaaS billing, pricing pages, payment gateways, or OPC narratives.
2. **Fail-Closed Verification**: Never bypass `head_sha`, `diff_sha`, `generation`, or attestation checks.
3. **Zero-Secret Sandboxes**: Task containers must never receive `DATABASE_URL`, `docker.sock`, attestation keys, Forge write tokens, or raw upstream LLM API keys.
4. **Minimal 12-Table Schema**: Preserve the canonical 12 PostgreSQL tables with strict org-level RLS.
5. **Forge-Agnostic Core**: Keep GitHub / GHE / GitLab / Gitea specifics inside `packages/forge`.

## Code Quality & Maintainability Standards
- Write clean, readable, properly indented multi-line TypeScript (never minify or compress tests/modules onto single lines).
- Prefer ESM-safe path resolution (`fileURLToPath(import.meta.url)`) over CommonJS globals (`__dirname`).
- Keep changes strictly minimal and scoped to declared Target Paths.

## Default Verification Commands
- `pnpm typecheck`
- `pnpm test`
- `pnpm build`

## Immutable Guard Paths
- `.github/workflows/**`
- `AGENTS.md`
- `WORKFLOW.md`
