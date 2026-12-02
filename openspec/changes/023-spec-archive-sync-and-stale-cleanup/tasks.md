# Tasks: 023-spec-archive-sync-and-stale-cleanup

- [ ] Add `archiveSpecChange` to `SpecStore`, `InMemorySpecStore`, and `PgSpecStore` (with strict org-level `withOrgTransaction` RLS).
- [ ] Update `SpecSyncService.syncProjectFromGitRepo()` to archive previously active `changeKey`s missing from active `openspec/changes/*` and return `archived: string[]` in `SpecSyncSummary`.
- [ ] Add integration test in `apps/control-plane/src/app.test.ts` verifying archive detection on re-sync.
- [ ] Run package builds, control-plane typecheck, and control-plane tests cleanly.
