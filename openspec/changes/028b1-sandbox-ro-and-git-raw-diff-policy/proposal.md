# Proposal: Sandbox `:ro` Workspace Decoupling & Git Tree-Mode Diff Policy (Wave 7A-2a)

## Why
Before upstream `Issue -> Investigation -> OpenSpec` workflows run read-only `gateway-only` investigation agents and validate spec-only diffs (`030`–`031`), two sandbox hardening gaps in `packages/sandbox/src/` must be closed:
1. `DockerSandboxProvider` and `KubernetesJobSandboxProvider` derive `:ro` workspace mounts solely from `network === 'none'` instead of `input.readOnlyWorkspace === true || input.network === 'none'`.
2. `evaluateDiffPolicy` inspects filename strings without parsing Git tree modes (`git diff --raw -z`), missing symlinks (`120000`), gitlinks (`160000`), executables (`100755`), and rename source+destination paths.

## What Changes
- **Decoupled `:ro` Workspace Mount (`packages/sandbox/src/docker-provider.ts`, `packages/sandbox/src/k8s-provider.ts`)**: Mount candidate workspaces read-only (`:ro` / `readOnly: true`) whenever `input.readOnlyWorkspace === true || input.network === 'none'`.
- **Git Tree-Mode Diff Policy (`packages/sandbox/src/diff-policy.ts`)**:
  - Export `parseGitRawDiffZ(rawOutput: string)` parsing `git diff --raw -z` records (`oldMode`, `newMode`, `status`, `path`, and optional `oldPath` for `R`/`C` renames/copies).
  - Export `evaluateRawDiffPolicy` (and wire optional `rawDiffZ` / `forbidExecutables` into `evaluateDiffPolicy`) to validate BOTH source and destination paths on renames/copies and reject mode `120000` (symlink), `160000` (gitlink/submodule), and `100755` (executable) when `forbidExecutables: true`.
- **Unit Tests (`packages/sandbox/src/`)**: Add unit tests verifying `:ro` mount with `readOnlyWorkspace: true` + `network: 'gateway-only'` across Docker and K8s providers, plus `parseGitRawDiffZ` & tree-mode/rename policy enforcement.

## Target Paths
- `packages/sandbox/src/`

## Acceptance Criteria
- `DockerSandboxProvider` and `KubernetesJobSandboxProvider` mount `:ro` when `readOnlyWorkspace: true` even with `network: 'gateway-only'`.
- `parseGitRawDiffZ` and diff policy checks reject symlinks (`120000`), gitlinks (`160000`), executables (`100755` when `forbidExecutables: true`), and rename-escape source/destination paths.
- All tests in `packages/sandbox` pass cleanly.

## Verification Commands
- `pnpm --filter @aidevos-open/contracts build`
- `pnpm --filter @aidevos-open/sandbox build`
- `pnpm --filter @aidevos-open/sandbox typecheck`
- `pnpm --filter @aidevos-open/sandbox test`
