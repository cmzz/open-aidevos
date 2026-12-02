# Proposal: Automatic Archived Spec Sync & Lifecycle Cleanup

## Context
When a completed OpenSpec is archived in Git (moved from `openspec/changes/<change-id>/` into `openspec/changes/archive/<change-id>/`), `SpecSyncService.syncProjectFromGitRepo()` currently leaves the old revision in the database with `state = 'frozen'`. As a result, completed specs accumulate forever in **Spec Intake** and **Batch Dispatch** even after they have been merged and archived in the repository.

## Scope & Target Paths
- `apps/control-plane/src/spec-sync-service.ts`
- `apps/control-plane/src/pg-spec-store.ts`
- `apps/control-plane/src/app.test.ts`

## Acceptance Criteria
1. Extend `SpecStore` in `apps/control-plane/src/spec-sync-service.ts` with `archiveSpecChange(orgId: string, projectId: string, changeKey: string): Promise<boolean>` and implement it cleanly in both `InMemorySpecStore` (updating all matching non-archived revisions to `state = 'archived'`) and `PgSpecStore` in `apps/control-plane/src/pg-spec-store.ts` (inside `withOrgTransaction`, running `UPDATE specs SET state = 'archived' WHERE org_id = $1 AND project_id = $2 AND change_key = $3 AND state <> 'archived'`).
2. Update `SpecSyncSummary` to include `archived: string[]`.
3. During `SpecSyncService.syncProjectFromGitRepo()`, after scanning the exact pinned Git tree at `sourceSha`, compare existing latest non-archived revisions for `(orgId, projectId)` against the set of discovered + rejected `changeKey`s; for any previously active `changeKey` no longer present under active `openspec/changes/*`, call `archiveSpecChange(...)` and record its `changeKey` in `summary.archived`.
4. Add a clean, readable Vitest test in `apps/control-plane/src/app.test.ts` proving that moving a synced OpenSpec into `openspec/changes/archive/` and re-syncing returns that `changeKey` in `archived` and transitions its stored state to `'archived'`.
5. Preserve strict org-level RLS and pass all workspace package builds, control-plane typecheck, and control-plane unit tests.

## Verification Commands
- `pnpm --filter "./packages/*" build`
- `pnpm --filter @aidevos-open/control-plane typecheck`
- `pnpm --filter @aidevos-open/control-plane test`
