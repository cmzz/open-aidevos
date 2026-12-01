# Proposal: Git-Pinned Spec Sync, Sandboxed Coding CLI, and Independent Read-Only Verifier

## Why
Currently `SpecSyncService` reads un-fetched `localRepoPath` directories and fabricates a SHA-1 on missing `git`, `apps/worker` runs `agent` tasks in-process on the worker host (where `/var/run/docker.sock` is mounted) without invoking any Coding CLI, `DockerSandboxProvider.hydrate()` is a no-op hash stub, verifier mounts workspaces `:rw` via container-local `/tmp` paths, and verifier echoes `run.diffSha` without recomputing it.

## What Changes
- Upgrade `SpecSyncService` to fetch a managed bare Git mirror and read `openspec/changes/*` from exact Git tree `source_sha` (fail-closed if commit does not exist); add `SecretResolver` for repo-scoped `forgeSecretRef` and Forge instance allowlisting; add persistent webhook delivery deduplication.
- Implement real Phase-1 `DockerSandboxProvider.hydrate()` (`--ignore-scripts` against configured mirror, emitting real `toolchainDigest`) and enforce hard deadlines in `observe()`.
- Move `agent` task execution out of the worker process into a `gateway-only` Docker sandbox invoking `buildFreshContextCliPlan()` (`codex` / `claude-code` + offline `demo` runner) with `buildGatewayRuntimeEnv()`.
- Fix sibling Docker mounts via a shared named workspace volume, mount verifier workspaces `:ro`, load trusted base before applying candidate bundle, independently recompute canonical `diff_sha`, evaluate aggregated workflow diff policy (`immutablePaths` + `allowedWriteGlobs`), enforce `WORKER_CONCURRENCY`, and kill active containers immediately on heartbeat `409`.

## Blueprint & Benchmark Heritage
- Completes the zero-secret `Hydrate-then-Isolate` pattern (`003`) and Fresh-Context CLI runner (`006`) in real containerized execution.

## Explicit Non-Goals
- No Kubernetes Job `K8sTransport` yet (scheduled for `017`).
- No cross-model adversarial review gate enforcement yet (scheduled for `016`).

## Target Paths
- `apps/control-plane/src/spec-sync-service.ts`
- `apps/worker/src/`
- `packages/sandbox/src/docker-provider.ts`
- `packages/coder/src/`

## Acceptance Criteria
- Dirty worktrees or non-existent `source_sha` produce 0 frozen spec revisions.
- Real Coding CLI executes inside `gateway-only` container with 0 DB/Docker/Forge/Attestation credentials.
- Verifier runs with `--network=none` and `:ro` mount, recomputes `diff_sha`, rejects missing commands or policy violations, and terminates immediately on timeout or lease loss (`409`).

## Verification Commands
- `pnpm typecheck`
- `pnpm test`
- `pnpm build`
