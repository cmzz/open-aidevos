# Tasks for Change 075b3c

- [ ] 1. Optimize `PersistentRunLogStore.appendEntries` to O(1) chunk-only writes when chunk listing is supported while keeping multi-replica `getEntries` visibility and fail-closed write ordering in `apps/control-plane/src/observability.ts` and `apps/control-plane/src/observability.test.ts`.
- [ ] 2. Update `apps/web/src/settings-hub.test.ts:237` from `'auto/gpt-6.1-sol'` to `'gpt-5-codex'`.
- [ ] 3. Update `README.md`, `docs/architecture.md`, `docs/quickstart.md`, `.env.example`, and `packages/openspec/src/docs-guard.test.ts` for `v0.3.1` (`33-table PostgreSQL 16 schema`, `10 migrations`, `0010_v031_hardening.sql`, `0.3.1` image tag) and run all verification commands.
