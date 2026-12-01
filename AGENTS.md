# AGENTS.md — Engineering Rules for `aidevos-open`

Before planning, editing, or reviewing code in this repository, read `PROJECT.md` and `docs/architecture.md`.

## Core Engineering Guardrails

1. **Zero Commercialization**: Never introduce SaaS billing, pricing pages, Stripe/WeChat/Alipay adapters, commercial delivery reservations, or OPC narratives. Use `quota_policies` strictly for engineering capacity limits.
2. **Fail-Closed Verification**: Never bypass `head_sha` / `diff_sha` / `generation` / attestation checks. Never add soft-skip fallbacks in verification or publication paths.
3. **Zero-Secret Sandbox Invariant**: Task sandboxes (`agent` and `verifier`) must never receive `DATABASE_URL`, `docker.sock`, attestation keys, or raw Forge write tokens.
4. **Forge-Agnostic Core**: Keep GitHub, GitHub Enterprise, GitLab, and Gitea protocol specifics inside `packages/forge`. Core orchestration (`packages/orchestration`, `apps/control-plane`) must depend only on `GitForgeAdapter`.
5. **Lease Fencing Invariant**: Every task heartbeat and terminal transition must verify `(org_id, run_id, task_id, generation, lease_epoch, lease_owner)` against DB time.
6. **Production Auth Posture**: In `AUTH_MODE=oidc`, never fall back to `x-tenant-id`, `default` org, or hardcoded `founder` roles.
7. **Always Verify**: Before finishing any code change, run `pnpm typecheck`, `pnpm test`, and `pnpm build`.
