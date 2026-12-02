# Proposal: Sandbox `:ro` Decoupling, Git Tree-Mode Diff Audit & Worker `cross_review` Gateway Wiring (Wave 7A-2a)

## Why
Before upstream `Issue -> Investigation -> OpenSpec` workflows run read-only `gateway-only` investigation agents and validate spec-only diffs (`030`–`031`), three sandbox and worker hardening gaps remain:
1. `DockerSandboxProvider` and `KubernetesJobSandboxProvider` derive `:ro` workspace mounts solely from `network === 'none'` instead of `input.readOnlyWorkspace === true || input.network === 'none'`.
2. `evaluateDiffPolicy` inspects filename strings without parsing Git tree modes (`git diff --raw -z`), missing symlinks (`120000`), gitlinks (`160000`), executables (`100755`), and rename source+destination paths.
3. `apps/worker/src/index.ts` omits `gatewayUrl`, `gatewayEnv`, `sentinelEnv`, `wireApi`, and `containerized: true` when building `cross_review` agent CLI plans.

## What Changes
- **Decoupled `:ro` Workspace Mount (`packages/sandbox/src/docker-provider.ts`, `packages/sandbox/src/k8s-provider.ts`)**: Mount candidate workspaces read-only (`:ro` / `readOnly: true`) whenever `input.readOnlyWorkspace === true || input.network === 'none'`.
- **Git Tree-Mode Diff Policy (`packages/sandbox/src/diff-policy.ts`)**:
  - Export `parseGitRawDiffZ(rawOutput: string)` parsing `git diff --raw -z` records (oldMode, newMode, status, path, oldPath for `R`/`C` renames/copies).
  - Extend `evaluateDiffPolicy` (or add `evaluateRawDiffPolicy`) to validate BOTH source and destination paths on renames/copies and reject mode `120000` (symlink), `160000` (gitlink/submodule), and `100755` (executable) when `forbidExecutables: true`.
- **Worker `cross_review` Gateway Wiring (`apps/worker/src/index.ts`)**: Pass `gatewayUrl`, `gatewayEnv`, `sentinelEnv`, `wireApi`, and `containerized: true` to `buildFreshContextCliPlan` on the `cross_review` path identically to primary agent execution.
- **Unit Tests (`packages/sandbox/src/`, `apps/worker/src/`)**: Add unit tests verifying `:ro` mount with `readOnlyWorkspace: true` + `network: 'gateway-only'`, `parseGitRawDiffZ` & tree-mode/rename policy enforcement, and `cross_review` gateway env propagation.

## Target Paths
- `packages/sandbox/src/`
- `apps/worker/src/`

## Acceptance Criteria
- `DockerSandboxProvider` and `KubernetesJobSandboxProvider` mount `:ro` when `readOnlyWorkspace: true` even with `network: 'gateway-only'`.
- `parseGitRawDiffZ` and diff policy checks reject symlinks (`120000`), gitlinks (`160000`), executables (`100755` when `forbidExecutables: true`), and rename-escape paths.
- Worker `cross_review` propagates corporate LLM gateway env, sentinel env, `wireApi`, and `containerized: true`.
- All sandbox and worker tests pass cleanly.

## Verification Commands
- `pnpm build`
- `pnpm --filter @aidevos-open/sandbox test`
- `pnpm --filter @aidevos-open/worker test`
