# Tasks: 028b1 Sandbox `:ro` Decoupling, Git Tree-Mode Diff Audit & Worker `cross_review` Gateway Wiring

- [ ] Update `packages/sandbox/src/docker-provider.ts` and `packages/sandbox/src/k8s-provider.ts` to mount `:ro` whenever `input.readOnlyWorkspace === true || input.network === 'none'`
- [ ] Add `parseGitRawDiffZ` and tree-mode (`120000`, `160000`, `100755` with `forbidExecutables`) + rename source/destination path checks in `packages/sandbox/src/diff-policy.ts`
- [ ] Wire `gatewayUrl`, `gatewayEnv`, `sentinelEnv`, `wireApi`, and `containerized: true` into the `cross_review` path in `apps/worker/src/index.ts`
- [ ] Add unit tests in `packages/sandbox/src/` and `apps/worker/src/` and verify using `proposal.md` commands
