# Tasks

- [x] Implement `scanOpenSpecChangesFromDir()` and markdown section extractor (`Target Paths`, `Acceptance Criteria`, `Verification Commands`) in `packages/openspec/src/repo-scanner.ts` with `lstat` symlink/traversal guards.
- [x] Add content-addressed spec bundle archiver and canonical `bundle_sha` computation over all files in `openspec/changes/<change-id>/`.
- [x] Wire `POST /api/v1/projects/:id/sync-specs` and `GET /api/v1/projects/:id/specs` in `apps/control-plane` to persist immutable `specs` revisions bound to `source_sha`.
- [x] Wire Forge push webhook handler (`github`, `ghe`, `gitlab`, `gitea`) to trigger incremental spec sync when `openspec/changes/` paths change.
- [x] Add unit & integration tests covering symlink rejection, idempotent re-sync (same `bundle_sha`), revision increment on spec edit, and skipping `openspec/changes/archive/`.
- [x] Verify with `pnpm build && pnpm typecheck && pnpm test`.
