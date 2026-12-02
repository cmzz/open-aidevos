# Proposal: Issue Intake Kernel Prerequisites & Security Hardening

## Why
Before introducing upstream `Issue -> Investigation -> OpenSpec -> Draft Spec PR` workflows, a code-verified audit uncovered 6 concrete kernel and security breakpoints in the existing runtime:
1. `PgOrchestrationRepository.completeTaskFenced` resets **all** tasks in a run on `failure_loop` instead of only downstream tasks reachable from `loopEdge.to_task`, which deadlocks multi-stage DAGs (e.g., `investigate -> author_spec -> lint_spec -> failure_loop -> author_spec`).
2. Control-plane webhook ingestion uses an in-memory deduplication `Set`, triggers `syncProjectSpecs` on any `push` touching `openspec/changes/` without checking `defaultBranch` (leaking unmerged Draft Spec PR branches into `specs`), and matches `review_merged` solely by `headSha`.
3. `GitHubForgeAdapter` and `GiteaForgeAdapter` ignore `x-github-event` / `x-gitea-event` headers (misclassifying PR reviews as `review_updated`), fall back to `randomUUID()` on missing delivery IDs, omit `'DELETE'` from `ForgeHttpClient`, and ignore `intent.draft` on Gitea.
4. `DockerSandboxProvider` and `KubernetesJobSandboxProvider` derive `:ro` workspace mounts from `network === 'none'` rather than an explicit `readOnlyWorkspace` flag, `apps/worker` hardcodes `readOnly` agents as post-candidate `cross_review`, and `cross_review` omits `gatewayEnv` / `sentinelEnv` / `gatewayUrl` inside Docker.
5. `evaluateDiffPolicy` inspects filename strings without checking Git tree modes (symlinks `120000`, gitlinks `160000`, executables `100755`, rename old+new paths), and `lintOpenSpec` accepts arbitrary shell strings in `verificationCommands` (an RCE vector once untrusted Issues influence Spec drafting).
6. `orchestrator-store.ts` overwrites `commands` on every `script` node with `specMeta.verificationCommands`, and `issue-compiler.ts` emits invalid `changeKey` characters and H2 `## Scenario:` headings ignored by `repo-scanner.ts`.

## What Changes
- **Multi-Stage Postgres `failure_loop` Fix**: Update `PgOrchestrationRepository.completeTaskFenced` to compute downstream reachable tasks from `loopEdge.to_task` (matching in-memory `DagSchedulerEngine`) and apply `classifyFailureCode` fail-fast semantics so `policy_denied` never loops.
- **Durable Webhook Dedupe & Default-Branch Sync Fence**: Replace in-memory `processedWebhookDeliveries` with durable Postgres `audit_events(org_id, event_key)` deduplication; restrict generic `push` OpenSpec sync strictly to `refs/heads/${project.defaultBranch}`; match `review_merged` by `(org_id, project_id, external_id)` with fallback verification.
- **Forge Webhook Routing & HTTP Hardening**: Route webhooks explicitly by `x-github-event` / `object_kind` / `x-gitea-event`, compute deterministic replay keys when delivery headers are absent, add `'DELETE'` to `ForgeHttpClient`, and support `Draft:` prefix on `GiteaForgeAdapter`.
- **Decoupled `:ro` Sandbox Mount & Worker Role Support**: Add explicit `readOnlyWorkspace?: boolean` to `SandboxProvider.start`, add `role` and `skipHydrate` fields to `SopNodeSchema`, fix `cross_review` gateway env propagation, and only apply `specMeta.verificationCommands` overrides to `role === 'verify'` script nodes.
- **Git Tree Mode Diff Audit & Trusted Command Registry**: Harden `evaluateDiffPolicy` using `git diff --raw -z` (checking both rename paths and rejecting symlinks, gitlinks, and executable files on spec-only diffs) and enforce a project-configurable trusted `verificationCommands` allowlist in `lintOpenSpec` / worker verification.
- **Static `issue-compiler.ts` Fixes**: Enforce canonical lowercase slug `changeKey` length (`<= 63`) and emit `### Scenario:` (H3) headings parsed by `repo-scanner.ts`.

## Blueprint & Benchmark Heritage
- Absorbs 2026 security lessons from **Clinejection** and `anthropics/claude-code-action < v1.0.94` (untrusted issue input & command injection containment) and closes parity gaps between `packages/orchestration` and `packages/db`.

## Explicit Non-Goals
- Does NOT add the `issue_intakes` database table, `packages/issue-intake`, or live Issue/Comment Forge workflows yet (delivered in `029`–`030`).
- Does NOT modify immutable guard files (`.github/workflows/**`, `AGENTS.md`, `WORKFLOW.md`).

## Target Paths
- `packages/contracts/src/`
- `packages/db/src/orchestration-repo.ts`
- `packages/forge/src/`
- `packages/sandbox/src/`
- `packages/openspec/src/`
- `apps/control-plane/src/app.ts`
- `apps/control-plane/src/orchestrator-store.ts`
- `apps/worker/src/index.ts`

## Acceptance Criteria
- Multi-stage Postgres DAG (`step_a -> step_b -> verify -> failure_loop -> step_b`) preserves `step_a = succeeded` on rework and terminates cleanly; `policy_denied` fails fast without consuming `rework_left`.
- Duplicate webhook deliveries are durably rejected across Control Plane restarts; pushing `openspec/changes/*` to a non-default branch never freezes or ingests a draft spec.
- GitHub, GitLab, and Gitea webhook normalizers strictly classify events by event headers and generate deterministic delivery keys when headers are omitted.
- `DockerSandboxProvider` and `KubernetesJobSandboxProvider` mount `:ro` whenever `readOnlyWorkspace: true` even with `network: 'gateway-only'`, and `cross_review` forwards corporate LLM gateway env & sentinels.
- `evaluateDiffPolicy` rejects symlinks (`120000`), gitlinks (`160000`), and rename-escape paths via `git diff --raw -z`; unregistered `verificationCommands` fail closed when a project command allowlist is configured.
- `compileIssueToOpenSpecDraft` always emits valid `changeKey` and H3 `### Scenario:` headings recognized by `scanOpenSpecChangesFromDir`.

## Verification Commands
- `pnpm build`
- `pnpm typecheck`
- `pnpm test`
