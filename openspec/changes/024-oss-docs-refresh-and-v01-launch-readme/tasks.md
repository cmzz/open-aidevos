# Tasks: 024-oss-docs-refresh-and-v01-launch-readme

- [ ] Refresh `README.md` with real `docs/assets/*.png` screenshots, accurate quickstart (`compose-demo` + port overrides), multi-backend flexibility, `pnpm cli`, and `SECURITY.md` link.
- [ ] Update `docs/adapters.md` to cover all 4 Forges + managed mirrors, multi-CLI Coder adapters (`codex`/`claude-code`/`opencode`/`internal-cli`), zero-secret LLM gateway, and two-phase Docker/K8s sandboxes.
- [ ] Update `docs/enterprise.md` to cover OIDC JWKS, Postgres `FORCE RLS`, Vault Transit KMS, S3 SigV4 ObjectStore, `CODEOWNERS`, and Helm deployment.
- [ ] Update `docs/operations.md` to cover live SSE, `/api/v1/runs/:id/logs`, `/metrics`, `pnpm cli`, `/reconcile-publish`, and `pnpm verify:fault-gates-live`.
- [ ] Verify with `pnpm --filter @aidevos-open/contracts build` and `pnpm --filter @aidevos-open/openspec test`.
