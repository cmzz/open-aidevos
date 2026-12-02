# Proposal: Enterprise Security Policy, Accurate Quickstart & Docs Regression Guard

## Context
As `aidevos-open` prepares for external open-source adopters and enterprise security reviews, two Day-1 product gaps currently create friction:
1. There is no root `SECURITY.md` explaining the Zero-Secret Sandbox threat model, fail-closed exact-SHA attestation chain, supported security boundaries, and responsible vulnerability disclosure process.
2. `docs/quickstart.md` still tells first-time users to select `standard-feature` during the zero-API-key `docker compose up` demo (which attempts to invoke `claude-code` without credentials) instead of `compose-demo`, and omits host port override environment variables (`POSTGRES_HOST_PORT`, `GITEA_HOST_PORT`, `CONTROL_PLANE_HOST_PORT`) as well as multi-backend (`codex`, `claude-code`, `opencode`, `internal-cli`) gateway setup.

## Scope & Target Paths
- `SECURITY.md`
- `docs/quickstart.md`
- `packages/openspec/src/docs-guard.test.ts`

## Acceptance Criteria
1. Root `SECURITY.md` exists and documents:
   - Supported security invariants (Zero-Secret Two-Phase Sandboxes, `--network=none` read-only offline verifier, fail-closed `(org_id, run_id, generation, head_sha, diff_sha)` attestation, org-level Postgres `FORCE ROW LEVEL SECURITY`, and non-root `uid=10001` `CapDrop=ALL` containers).
   - Explicitly forbidden secrets inside task sandboxes (`DATABASE_URL`, `docker.sock`, attestation signing keys, Forge write tokens, raw upstream LLM API keys).
   - Responsible vulnerability disclosure instructions and target response timelines (without any commercialization or SaaS billing language).
2. `docs/quickstart.md` is updated so that:
   - Option A (`docker compose up`) explicitly instructs users to pick `compose-demo` for the zero-API-key local Gitea loop and documents overriding conflicting host ports (`POSTGRES_HOST_PORT`, `GITEA_HOST_PORT`, `CONTROL_PLANE_HOST_PORT`).
   - A clear section explains connecting a real GitHub/GitLab repository and running real coding CLIs (`codex`, `claude-code`, `opencode`, or `internal-cli`) via the zero-secret LLM gateway (`OPENAI_UPSTREAM_URL` / `OPENAI_API_KEY` / `ANTHROPIC_API_KEY`) and Screen 2 Backend/Model selector.
3. `packages/openspec/src/docs-guard.test.ts` verifies via Vitest that `SECURITY.md` exists with the required zero-secret & fail-closed sections, and `docs/quickstart.md` references `compose-demo` and host port overrides (preventing future docs drift).
4. All existing tests in `@aidevos-open/openspec` continue to pass with zero regressions.

## Verification Commands
- `pnpm --filter @aidevos-open/contracts build`
- `pnpm --filter @aidevos-open/openspec test`
