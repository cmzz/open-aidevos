# Tasks for Change 075b0

- [ ] 1. Fix PostgreSQL `$3::int` parameter typing in `packages/db/src/orchestration-repo.ts` (`rework_loop` `UPDATE runs`).
- [ ] 2. Add `packages/db/migrations/0010_v031_hardening.sql` with `browser_binding_hash`, delivery-plan lifecycle columns, nullable `initiated_by_user_id` + `initiated_by_subject`, and `daily_token_usage` with `FORCE ROW LEVEL SECURITY`.
- [ ] 3. Update `packages/db/src/schema.test.ts` for 33 domain tables and migration `0010_v031_hardening.sql`.
- [ ] 4. Verify with `pnpm build`, `pnpm typecheck`, and `pnpm --filter @aidevos-open/db test`.
