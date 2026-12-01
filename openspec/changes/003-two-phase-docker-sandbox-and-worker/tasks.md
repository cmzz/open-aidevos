# Tasks

- [x] Implement real `DockerSandboxProvider` (`hydrate`, `start`, `observe`, `listManaged`, `terminate`) in `packages/sandbox/src/docker-provider.ts` enforcing `buildHardenedDockerSpec`.
- [x] Implement `evaluateDiffPolicy()` in `packages/sandbox/src/diff-policy.ts` enforcing `immutablePaths`, `allowedWriteGlobs`, and CBSE hook/config checks.
- [x] Implement clean candidate `git bundle` exporter in `apps/worker/src/git-mirror.ts`.
- [x] Wire `apps/worker/src/index.ts` claim -> heartbeat -> orphan container reaper loop.
- [x] Add unit tests verifying `immutablePaths` / CBSE tamper triggers violations and orphan reaper removes dead containers.
- [x] Verify with `pnpm build && pnpm typecheck && pnpm test`.
