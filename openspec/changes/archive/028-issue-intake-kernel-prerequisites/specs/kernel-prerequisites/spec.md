# Spec: Issue Intake Kernel Prerequisites & Security Hardening

### Scenario: Multi-stage Postgres failure_loop preserves upstream completed tasks
- WHEN a run executes `investigate (succeeded) -> author_spec -> lint_spec` and `lint_spec` fails with a retryable verification code triggering a `failure_loop` to `author_spec`
- THEN `PgOrchestrationRepository.completeTaskFenced` increments `generation`, resets only `author_spec` (`ready`) and `lint_spec` (`waiting`), and leaves `investigate` in `succeeded` state so the run can complete cleanly.

### Scenario: Policy denial fails fast without consuming rework budget
- WHEN a verifier task fails with `failureCode` classified as `policy_denied`
- THEN `PgOrchestrationRepository.completeTaskFenced` transitions the run directly to `failed` without decrementing `rework_left` or resetting tasks.

### Scenario: Non-default branch push does not freeze draft OpenSpecs
- WHEN a Forge `push` webhook touches `openspec/changes/issue-42-demo/proposal.md` on `refs/heads/ai-delivery/org/run/g1` (not `project.defaultBranch`)
- THEN Control Plane acknowledges the webhook with `synced: false` and does not invoke `SpecSyncService.syncProjectSpecs`.

### Scenario: Read-only gateway-only agent receives kernel-enforced read-only workspace mount
- WHEN a sandbox starts with `network: 'gateway-only'` and `readOnlyWorkspace: true`
- THEN `DockerSandboxProvider` and `KubernetesJobSandboxProvider` mount the repository checkout read-only (`:ro` / `readOnly: true`) while still forwarding corporate LLM gateway env and sentinel keys.

### Scenario: Raw Git diff policy blocks symlinks, gitlinks, and rename escapes
- WHEN `evaluateDiffPolicy` inspects `git diff --raw -z` containing a `120000` symlink, `160000` gitlink, or rename moving a file outside `allowedWriteGlobs`
- THEN verification fails closed with `OUT_OF_ALLOWED_WRITE_SCOPE` or `FORBIDDEN_FILE_MODE`.

### Scenario: Untrusted verificationCommands are blocked by trusted command allowlist
- WHEN an OpenSpec declares a verification command containing shell metacharacters or outside the project's trusted command allowlist
- THEN `validateVerificationCommands` fails closed and blocks execution.
