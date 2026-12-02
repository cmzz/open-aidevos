# Proposal: Issue Intake Forge Webhook Routing & Control-Plane Sync Fence (Wave 7A-1b)

## Why
Before upstream `Issue -> Draft Spec PR` workflows accept untrusted Issue and Comment webhooks (`029`–`032`), two webhook and spec-sync security gaps in `packages/forge` and `apps/control-plane` must be closed:
1. `GitHubForgeAdapter` and `GiteaForgeAdapter` ignore `x-github-event` / `x-gitea-event` headers (misclassifying PR reviews as `review_updated`), fall back to `randomUUID()` on missing delivery IDs, omit `'DELETE'` from `ForgeHttpClient`, and ignore `intent.draft` on Gitea.
2. Control-plane webhook ingestion uses an in-memory deduplication `Set`, triggers `syncProjectSpecs` on any `push` touching `openspec/changes/` without checking `defaultBranch` (leaking unmerged Draft Spec PR branches into `specs`), matches `review_merged` solely by `headSha`, and overwrites `commands` on all `script` nodes instead of only verify nodes.

## What Changes
- **Forge Webhook Routing & HTTP Hardening (`packages/forge/src/index.ts`)**:
  - Route webhooks explicitly by `x-github-event`, `object_kind` (GitLab), and `x-gitea-event` so review comments (`pull_request_review`, `pull_request_review_comment`, `issue_comment`) are never misclassified as `review_updated`.
  - Compute deterministic `sha256(forgeKind + ':' + repoId + ':' + eventHeader + ':' + rawBody)` fallback delivery keys when delivery headers are absent.
  - Add `'DELETE'` to `ForgeHttpClient` supported HTTP methods.
  - Prepend `Draft: ` to Gitea PR titles in `GiteaForgeAdapter.upsertReview` when `intent.draft === true` (without double-prefixing if already prefixed with `Draft: `).
- **Control Plane Webhook & Spec Sync Fence (`apps/control-plane/src/app.ts`, `apps/control-plane/src/orchestrator-store.ts`)**:
  - Deduplicate webhooks durably via Postgres `audit_events` (`event_key = webhook:<forgeKind>:<repoId>:<deliveryId>`) when Postgres persistence is active (retaining in-memory dedupe in non-PG unit test mode).
  - Trigger `specSync.syncProjectSpecs()` on `push` ONLY when `event.targetRef === 'refs/heads/' + project.defaultBranch`.
  - Match `review_merged` by `(org_id, project_id, external_id)` when `event.reviewId` is present, falling back to `headSha` only when `reviewId` is absent.
  - In `orchestrator-store.ts`, only overwrite script node `commands` with `specMeta.verificationCommands` when `(t.input as { role?: string }).role === undefined || (t.input as { role?: string }).role === 'verify'`.
- **Tests (`packages/forge/src/`, `apps/control-plane/src/`)**:
  - Add unit/integration tests covering header-based webhook routing, deterministic fallback delivery keys, `'DELETE'` method typing, Gitea `Draft: ` prefix (normal + already-prefixed), default-branch `push` fence, durable webhook dedupe, `(project_id, external_id)` `review_merged` matching, and non-verify script node preservation.

## Target Paths
- `packages/forge/src/`
- `apps/control-plane/src/`

## Acceptance Criteria
- GitHub, GitLab, and Gitea webhook normalizers strictly classify events by headers and produce deterministic delivery IDs when headers are omitted; `GiteaForgeAdapter` prefixes `Draft: ` once when `intent.draft === true`; `ForgeHttpClient` allows `'DELETE'`.
- Control plane rejects duplicate webhook deliveries, ignores non-default-branch `push` events for `SpecSyncService`, matches `review_merged` by `external_id` first, and preserves non-verify script node commands.
- All Forge and Control Plane tests pass cleanly.

## Verification Commands
- `pnpm build`
- `pnpm --filter @aidevos-open/forge test`
- `pnpm --filter @aidevos-open/control-plane test`
