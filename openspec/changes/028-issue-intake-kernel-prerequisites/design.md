# Design: Issue Intake Kernel Prerequisites & Security Hardening

## 1. Multi-Stage Postgres `failure_loop` Reachability
- In `packages/db/src/orchestration-repo.ts`, replace the run-wide task reset inside `completeTaskFenced` with a BFS/DFS over `task_edges (kind = 'success')` starting at `loopEdge.to_task`.
- Reset ONLY tasks in `reachableIds` (`state = CASE WHEN id = $toTask THEN 'ready' ELSE 'waiting' END`, `generation = nextGen`, `attempt_no = 0`, clearing lease fields). Upstream tasks such as `investigate` remain `succeeded` and keep their recorded outputs.
- Before taking a `failure_loop`, classify `input.failureCode` via `classifyFailureCode`; if `'policy_denied'`, transition the run directly to `'failed'` without decrementing `rework_left`.

## 2. Webhook Hardening & Default-Branch Sync Fence
- **Durable Dedupe**: Persist webhook receipts via `audit_events` (`event_key = webhook:<forgeKind>:<repoId>:<deliveryId>`) using `ON CONFLICT (org_id, event_key) DO NOTHING` (with an in-memory map only in non-PG unit test mode). Reject duplicate keys whose `payloadSha` differs.
- **Deterministic Delivery Key**: In `packages/forge/src/index.ts`, if `x-github-delivery` / `x-gitea-delivery` / `x-gitlab-event-uuid` is absent, compute `sha256(forgeKind + ':' + repoId + ':' + eventHeader + ':' + rawBody)` rather than `crypto.randomUUID()`.
- **Header-Based Routing**: Inspect `x-github-event` (`pull_request`, `pull_request_review`, `pull_request_review_comment`, `issues`, `issue_comment`, `push`), `object_kind` on GitLab, and `x-gitea-event` on Gitea so review comments are never misclassified as `review_updated`.
- **Default-Branch Fence**: In `apps/control-plane/src/app.ts`, trigger `specSync.syncProjectSpecs()` on `push` ONLY when `event.targetRef === 'refs/heads/' + project.defaultBranch`.
- **Authoritative `review_merged` Lookup**: Match merged PRs by `(org_id, project_id, external_id)` when `event.reviewId` is present, falling back to `headSha` only for legacy test fixtures.

## 3. Sandbox `:ro` Decoupling & Node Role Contract
- Extend `SopNodeSchema` in `packages/contracts/src/index.ts` with:
  - `role?: 'investigate' | 'repro' | 'author_spec' | 'lint_spec' | 'implement' | 'verify' | 'cross_review'`
  - `skipHydrate?: boolean`
- Add `readOnlyWorkspace?: boolean` to `SandboxStartInput` in `packages/contracts/src/index.ts` and enforce `:ro` mount in `DockerSandboxProvider.start` and `KubernetesJobSandboxProvider` whenever `input.readOnlyWorkspace === true || input.network === 'none'`.
- In `apps/worker/src/index.ts`, fix the `cross_review` execution path to pass `gatewayUrl`, `gatewayEnv`, `sentinelEnv`, `wireApi`, and `containerized: true` identically to primary agent execution.
- In `apps/control-plane/src/orchestrator-store.ts`, only overwrite script node `commands` with `specMeta.verificationCommands` when `node.role === undefined || node.role === 'verify'`.

## 4. Diff Tree-Mode Audit & Trusted `verificationCommands` Allowlist
- Add a raw Git diff parser (`parseGitRawDiffZ`) in `packages/sandbox/src/diff-policy.ts` accepting `git diff --raw -z <base>..<head>` output, validating both source and destination paths on renames (`R`/`C`) and rejecting mode `120000` (symlink), `160000` (gitlink/submodule), and (when `forbidExecutables: true`) `100755`.
- Add `validateVerificationCommands(commands, allowedPrefixesOrPatterns)` in `packages/openspec/src/index.ts` rejecting shell metacharacters (`;`, `&&`, `||`, `|`, `` ` ``, `$(`, `>`, `<`) and unregistered commands when a project command allowlist is configured.
