# Proposal: Issue Intake Sandbox, Worker & OpenSpec Hardening (Wave 7A-2)

## Why
Following Wave 7A-1 (`028a`), three runtime and security prerequisites in `packages/sandbox`, `packages/openspec`, and `apps/worker` must be hardened before upstream Issue-driven workflows author or lint OpenSpecs:
1. `DockerSandboxProvider` and `KubernetesJobSandboxProvider` derive `:ro` workspace mounts solely from `network === 'none'` rather than `input.readOnlyWorkspace`, preventing read-only `gateway-only` investigation agents.
2. `apps/worker/src/index.ts` omits `gatewayUrl`, `gatewayEnv`, `sentinelEnv`, `wireApi`, and `containerized: true` on the `cross_review` execution path.
3. `evaluateDiffPolicy` inspects filename strings without checking Git tree modes (symlinks `120000`, gitlinks `160000`, executables `100755`, rename old+new paths), `lintOpenSpec` accepts arbitrary shell strings in `verificationCommands` (an RCE risk once untrusted Issues influence Spec drafting), and `issue-compiler.ts` emits invalid `changeKey` characters/lengths and H2 `## Scenario:` headings ignored by `repo-scanner.ts`.

## What Changes
- **Decoupled `:ro` Sandbox Mount (`packages/sandbox/src/`)**: Enforce read-only workspace mounting in `DockerSandboxProvider.start` and `KubernetesJobSandboxProvider` whenever `input.readOnlyWorkspace === true || input.network === 'none'`.
- **Git Tree Mode Diff Audit (`packages/sandbox/src/diff-policy.ts`)**: Add `parseGitRawDiffZ` accepting `git diff --raw -z` output, validating both source and destination paths on renames/copies (`R`/`C`), and rejecting symlinks (`120000`), gitlinks (`160000`), and executable files (`100755`) when `forbidExecutables: true`.
- **Worker `cross_review` Gateway Wiring (`apps/worker/src/index.ts`)**: Forward `gatewayUrl`, `gatewayEnv`, `sentinelEnv`, `wireApi`, and `containerized: true` on the `cross_review` agent path identically to primary agent execution.
- **Trusted `verificationCommands` Allowlist & `issue-compiler.ts` Fix (`packages/openspec/src/`)**:
  - Export `validateVerificationCommands(commands, allowedPrefixes?)` rejecting shell metacharacters (`;`, `&&`, `||`, `|`, backticks, `$(`, `>`, `<`) and unregistered commands when an allowlist is configured.
  - Fix `compileIssueToOpenSpecDraft` in `packages/openspec/src/issue-compiler.ts` to enforce canonical lowercase slug `changeKey` (`<= 63` chars) and emit H3 `### Scenario:` headings parsed by `scanOpenSpecChangesFromDir`.

## Target Paths
- `packages/sandbox/src/`
- `packages/openspec/src/`
- `apps/worker/src/`

## Acceptance Criteria
- `DockerSandboxProvider` and `KubernetesJobSandboxProvider` mount `:ro` whenever `readOnlyWorkspace: true`, even with `network: 'gateway-only'`.
- `parseGitRawDiffZ` + `evaluateDiffPolicy` reject symlinks (`120000`), gitlinks (`160000`), executable files (when `forbidExecutables: true`), and rename-escape source/destination paths.
- `cross_review` passes gateway endpoint, sentinel env, wireApi, and containerized flags inside Docker.
- `validateVerificationCommands` fails closed on shell metacharacters or disallowed command prefixes; `compileIssueToOpenSpecDraft` always emits valid `changeKey` (`<= 63`) and H3 `### Scenario:` headings recognized by `scanOpenSpecChangesFromDir`.

## Verification Commands
- `pnpm build`
- `pnpm typecheck`
- `pnpm test`
