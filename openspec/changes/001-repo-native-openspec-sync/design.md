# Design: Repo-Native OpenSpec Sync

## Discovery Flow
1. Control Plane (or trusted mirror sync job) resolves the target branch head `source_sha` via `GitForgeAdapter.readRef` or authenticated bare mirror fetch.
2. `scanOpenSpecChangesFromDir(repoRoot)` enumerates `openspec/changes/<change-id>/` (excluding `archive/`), parses `proposal.md`, `design.md`, `tasks.md`, and `specs/**/spec.md`, extracts `Target Paths`, `Acceptance Criteria`, and `Verification Commands`, and runs `lintOpenSpec()`.
3. For each discovered change, compute deterministic `bundle_sha` over canonical normalized files (sorted relative paths, LF line endings) and store the immutable bundle in the content-addressed object store.
4. Upsert into `specs`: if `(org_id, project_id, change_key)` already has a latest revision with identical `bundle_sha`, no-op; otherwise allocate `revision = prev + 1` in state `frozen` (if `lint.ready`) or `draft` (if lint errors exist).

## Security & Failure Boundaries
- Never execute any scripts, hooks, or symlinks while reading `openspec/changes/*` (`lstat` rejects symlinks escaping the change directory).
- Reject specs exceeding 5 MiB total artifact size or path traversal (`..`).
- Webhook sync verifies Forge signature first and always confirms `source_sha` via Forge API/Git fetch.
