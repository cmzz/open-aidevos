# Tasks: 044-docs-v010-phase-d-closed-loop-and-changelog

- [ ] Update `README.md` with the Phase D Issue-to-OpenSpec-to-PR pipeline, 13-table RLS architecture, and 6 fault-injection gates while keeping the quickstart and screenshots intact.
- [ ] Update `CHANGELOG.md` for the 13-table schema, Phase D features, and self-bootstrapped milestones `028`–`043` and `issue-41`.
- [ ] Add a concise Issue-to-OpenSpec & `aidevos intakes <projectId>` section to `docs/quickstart.md` without breaking any guarded strings.
- [ ] Extend `packages/openspec/src/docs-guard.test.ts` to verify `README.md` and `CHANGELOG.md` coverage and zero commercialization terms.
- [ ] Verify with `pnpm build`, `pnpm typecheck`, and `pnpm --filter @aidevos-open/openspec test`.
