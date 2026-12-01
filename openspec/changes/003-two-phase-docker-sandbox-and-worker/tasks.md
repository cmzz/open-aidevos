# Tasks

- [ ] Implement real `DockerSandboxProvider` (`hydrate`, `start`, `observe`, `listManaged`, `terminate`) in `packages/sandbox/src/docker-provider.ts` enforcing `buildHardenedDockerSpec`.
- [ ] Implement `evaluateDiffPolicy()` in `packages/sandbox/src/diff-policy.ts` enforcing `immutablePaths`, `allowedWriteGlobs`, and CBSE hook/config checks.
- [ ] Implement bare repo mirror manager and candidate `git bundle` exporter/verifier in `apps/worker/src/git-mirror.ts`.
- [ ] Wire `apps/worker/src/index.ts` claim -> heartbeat (15s) -> hydrate -> sandbox execution -> terminal report loop + orphan container reaper.
- [ ] Add unit & Docker integration tests verifying: `--network=none` blocks outbound connections, `immutablePaths` tamper triggers `policy_denied`, and killing a worker leaves 0 leaked containers after reaper pass.
- [ ] Verify with `pnpm build && pnpm typecheck && pnpm test`.
