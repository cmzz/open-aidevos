# Tasks: 067a-ci-live-infra-and-docs-parity

- [ ] Update `scripts/verify-live-infra.mjs` to dynamically assert all SQL migrations in `packages/db/migrations/` (0001–0008+) and verify `aidevos_app` cross-org RLS isolation on `products`.
- [ ] Update `PROJECT.md`, `docs/architecture.md`, and `README.md` to document the 31-table schema and migrations `0006`–`0008` without removing any existing Phase D / v0.2.0 guard strings or introducing commercialization terms.
- [ ] Add a v0.3 live-infra and 31-table documentation guard test in `packages/openspec/src/docs-guard.test.ts`.
- [ ] Run `pnpm build`, `pnpm typecheck`, and `pnpm --filter @aidevos-open/openspec test` to verify all checks pass.
