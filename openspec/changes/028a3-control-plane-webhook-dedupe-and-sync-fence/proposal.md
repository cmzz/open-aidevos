# Proposal: Control-Plane Durable Webhook Dedupe, Default-Branch Sync Fence & Role-Scoped Commands (Wave 7A-1c)

## Why
Before upstream Draft Spec PR branches push `openspec/changes/*` to non-default branches (`029`–`032`), four Control Plane webhook and orchestration fences are required:
1. Webhook deduplication currently uses an in-memory `Set` that resets on restart.
2. Generic `push` webhooks trigger `SpecSyncService` without verifying `event.targetRef === 'refs/heads/' + project.defaultBranch`, which would ingest unmerged Draft Spec PR branches.
3. `review_merged` webhook handling matches solely by `headSha` instead of `(org_id, project_id, external_id)` first.
4. `orchestrator-store.ts` overwrites `commands` on all `script` nodes with `specMeta.verificationCommands` instead of scoping overrides to `role === undefined || role === 'verify'`.

## What Changes
- **Durable Webhook Deduplication (`apps/control-plane/src/app.ts`)**: Deduplicate webhook deliveries via Postgres `audit_events` (`event_key = webhook:<forgeKind>:<repoId>:<deliveryId>`, `ON CONFLICT DO NOTHING` / existing lookup) when Postgres persistence is active, keeping in-memory dedupe for non-PG unit test mode.
- **Default-Branch `push` Sync Fence (`apps/control-plane/src/app.ts`)**: Trigger `specSync.syncProjectSpecs()` on `push` ONLY when `event.targetRef === 'refs/heads/' + project.defaultBranch`.
- **Authoritative `review_merged` Lookup (`apps/control-plane/src/app.ts`)**: Match merged PRs by `(org_id, project_id, external_id)` when `event.reviewId` is present, falling back to `headSha` only when `reviewId` is absent.
- **Role-Scoped `verificationCommands` (`apps/control-plane/src/orchestrator-store.ts`)**: Only overwrite `script` node `commands` with `specMeta.verificationCommands` when `t.input.role === undefined || t.input.role === 'verify'`.
- **Tests (`apps/control-plane/src/`)**: Add unit/integration tests covering non-default-branch push ignore, duplicate delivery rejection, `external_id` merge matching, and non-verify script node preservation (`role: 'lint_spec'`).

## Target Paths
- `apps/control-plane/src/`

## Acceptance Criteria
- Non-default-branch `push` webhooks never trigger `SpecSyncService`; duplicate webhook deliveries are rejected; `review_merged` matches by `external_id` first; non-verify script nodes retain their template commands.
- `pnpm build` and `pnpm --filter @aidevos-open/control-plane test` pass cleanly.

## Verification Commands
- `pnpm build`
- `pnpm --filter @aidevos-open/control-plane typecheck`
- `pnpm --filter @aidevos-open/control-plane test`
