# Tasks: 037 Preserve `node` and Explicit Verification Commands in `repo-scanner.ts`

- [ ] Update `VERIFICATION_COMMAND_PATTERN` and explicit `## Verification Commands` extraction in `packages/openspec/src/repo-scanner.ts` so `node --test` / `node -e` commands are preserved while prose outside the section remains ignored
- [ ] Add unit test in `packages/openspec/src/repo-scanner.test.ts` covering `node --test` and `node -e "process.exit(0)"` extraction and `lint.ready === true`
- [ ] Verify cleanly using `proposal.md` commands
