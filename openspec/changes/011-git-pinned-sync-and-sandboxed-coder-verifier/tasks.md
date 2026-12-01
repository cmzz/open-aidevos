# Tasks: 011 Git-Pinned Sync & Sandboxed Coder/Verifier

- [ ] Replace `localRepoPath` scanning with managed Git mirror + exact `source_sha` tree reads and webhook delivery dedupe
- [ ] Add `SecretResolver` for `forgeSecretRef` and Forge instance allowlist
- [ ] Implement real Phase-1 `hydrate()` container and hard `observe()` deadline enforcement in `DockerSandboxProvider`
- [ ] Execute `agent` tasks inside `gateway-only` Docker sandboxes using `buildFreshContextCliPlan()` + `buildGatewayRuntimeEnv()`
- [ ] Switch sibling sandbox mounts to shared named volume, enforce `:ro` on verifier, recompute canonical `diff_sha`, and enforce `WORKER_CONCURRENCY` + `409` kill
- [ ] Verify with `pnpm typecheck && pnpm test && pnpm build`
