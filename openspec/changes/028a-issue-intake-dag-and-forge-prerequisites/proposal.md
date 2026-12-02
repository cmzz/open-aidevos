# Proposal: Issue Intake DAG, Forge & Control-Plane Prerequisites (Wave 7A-1)

## Why
Before introducing upstream `Issue -> Investigation -> OpenSpec -> Draft Spec PR` workflows (`029`–`032`), four kernel prerequisites in `contracts`, `db`, `forge`, and `control-plane` must be hardened so multi-stage DAGs, webhooks, and spec syncing operate safely under untrusted Issue traffic:
1. `PgOrchestrationRepository.completeTaskFenced` resets **all** tasks in a run on `failure_loop` instead of only downstream tasks reachable from `loopEdge.to_task`, which deadlocks multi-stage DAGs (`investigate -> author_spec -> lint_spec -> failure_loop -> author_spec`), and does not fail-fast on `policy_denied`.
2. Control-plane webhook ingestion uses an in-memory deduplication `Set`, triggers `syncProjectSpecs` on any `push` touching `openspec/changes/` without checking `defaultBranch` (leaking unmerged Draft Spec PR branches into `specs`), and matches `review_merged` solely by `headSha`.
3. `GitHubForgeAdapter` and `GiteaForgeAdapter` ignore `x-github-event` / `x-gitea-event` headers (misclassifying PR reviews as `review_updated`), fall back to `randomUUID()` on missing delivery IDs, omit `'DELETE'` from `ForgeHttpClient`, and ignore `intent.draft` on Gitea.
4. `orchestrator-store.ts` overwrites `commands` on every `script` node with `specMeta.verificationCommands` instead of scoping overrides to `role === 'verify'` (or unset role).

## What Changes
- **Contracts (`packages/contracts/src/index.ts`)**:
  - Extend `SopNodeSchema` with optional `role?: 'investigate' | 'repro' | 'author_spec' | 'lint_spec' | 'implement' | 'verify' | 'cross_review'` and `skipHydrate?: boolean`.
  - Extend `SandboxStartInput` with optional `readOnlyWorkspace?: boolean`.
  - Export a shared pure `classifyFailureCode` helper (or failure classification helper) usable by both `packages/db` and `packages/orchestration` without creating a circular or undeclared dependency from `packages/db` to `@aidevos-open/orchestration`.
- **Multi-Stage Postgres `failure_loop` (`packages/db/src/orchestration-repo.ts`)**:
  - In `completeTaskFenced`, compute downstream reachable tasks via BFS/DFS over `task_edges (kind = 'success')` starting from `loopEdge.to_task`.
  - Reset ONLY tasks in `reachableIds` (`state = CASE WHEN id = $toTask THEN 'ready' ELSE 'waiting' END`, `generation = nextGen`, `attempt_no = 0`, clearing lease fields), leaving upstream completed tasks (such as `investigate`) in `succeeded`.
  - Classify `input.failureCode` before taking a `failure_loop`; if `policy_denied`, transition the run directly to `failed` without consuming `rework_left`.
- **Forge Webhook Routing & HTTP Hardening (`packages/forge/src/index.ts`)**:
  - Route webhooks explicitly by `x-github-event`, `object_kind` (GitLab), and `x-gitea-event` so review comments are never misclassified as `review_updated`.
  - Compute deterministic `sha256(forgeKind + ':' + repoId + ':' + eventHeader + ':' + rawBody)` fallback delivery keys when delivery headers are absent.
  - Add `'DELETE'` to `ForgeHttpClient` supported HTTP methods, and prepend `Draft: ` on Gitea PR titles when `intent.draft === true` (if not already prefixed).
- **Control Plane Webhook & Spec Sync Fence (`apps/control-plane/src/app.ts`, `apps/control-plane/src/orchestrator-store.ts`)**:
  - Deduplicate webhooks durably via `audit_events` (`event_key = webhook:<forgeKind>:<repoId>:<deliveryId>`) in Postgres mode (keeping in-memory map for non-PG unit tests).
  - Trigger `specSync.syncProjectSpecs()` on `push` ONLY when `event.targetRef === 'refs/heads/' + project.defaultBranch`.
  - Match `review_merged` by `(org_id, project_id, external_id)` when `event.reviewId` is present, falling back to `headSha` only when absent.
  - In `orchestrator-store.ts`, only overwrite script node `commands` with `specMeta.verificationCommands` when `node.role === undefined || node.role === 'verify'`.

## Explicit Non-Goals
- Does NOT touch `packages/sandbox`, `packages/openspec`, or `apps/worker` (delivered separately in `028b-issue-intake-sandbox-and-openspec-hardening`).
- Does NOT add database migrations or `issue_intakes` yet (delivered in `029`).

## Target Paths
- `packages/contracts/src/`
- `packages/db/src/`
- `packages/forge/src/`
- `apps/control-plane/src/`

## Acceptance Criteria
- Multi-stage Postgres DAG (`step_a -> step_b -> verify -> failure_loop -> step_b`) preserves `step_a = succeeded` on rework; `policy_denied` fails fast without consuming `rework_left`.
- Duplicate webhook deliveries are durably deduplicated; pushing `openspec/changes/*` to a non-default branch never triggers `SpecSyncService`.
- GitHub, GitLab, and Gitea webhook normalizers classify events by event headers and generate deterministic delivery keys when headers are omitted; Gitea supports `intent.draft` via `Draft: ` prefix; `ForgeHttpClient` supports `'DELETE'`.
- `orchestrator-store.ts` preserves non-verify script node commands (e.g. `role: 'lint_spec'`) even when `specMeta.verificationCommands` is populated.
- Unit & integration tests cover all 4 areas and pass cleanly.

## Verification Commands
- `pnpm build`
- `pnpm typecheck`
- `pnpm test`
