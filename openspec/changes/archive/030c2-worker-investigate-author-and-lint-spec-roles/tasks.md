# Tasks: 030c2 Worker `investigate`, `author_spec`, and Offline `lint_spec` Role Execution

- [ ] Add `parseTriageReportOutput` and role-aware `investigate` (`readOnlyWorkspace: true`), `author_spec` (path-locked), `lint_spec` (`evaluateSpecSlopGates` + `git diff --raw -z`), and `skipHydrate` handling in `apps/worker/src/index.ts`
- [ ] Add unit tests in `apps/worker/src/issue-roles.test.ts` covering all 3 roles, `skipHydrate`, and fail-closed Anti-Slop rejection
- [ ] Verify cleanly using `proposal.md` commands
