# Tasks: 028b1 Sandbox `:ro` Workspace Decoupling & Git Tree-Mode Diff Policy

- [ ] Update `packages/sandbox/src/docker-provider.ts` and `packages/sandbox/src/k8s-provider.ts` to mount `:ro` whenever `input.readOnlyWorkspace === true || input.network === 'none'`
- [ ] Export `parseGitRawDiffZ` and tree-mode (`120000`, `160000`, `100755` with `forbidExecutables`) + rename source/destination path checks in `packages/sandbox/src/diff-policy.ts`
- [ ] Add unit tests in `packages/sandbox/src/` covering `:ro` decoupling and raw Git tree-mode diff audits
- [ ] Verify cleanly using `proposal.md` commands
