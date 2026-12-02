# Tasks: 028b2 OpenSpec Trusted Verification Command Allowlist & Issue Compiler Fixes

- [ ] Export `validateVerificationCommands(commands, allowedPrefixes?)` in `packages/openspec/src/index.ts` rejecting shell metacharacters and unregistered prefixes, and integrate with `lintOpenSpec`
- [ ] Fix `compileIssueToOpenSpecDraft` in `packages/openspec/src/issue-compiler.ts` to enforce canonical lowercase slug `changeKey` (`<= 63` chars) and emit H3 `### Scenario:` headings
- [ ] Add unit tests covering `validateVerificationCommands`, `lintOpenSpec`, and `compileIssueToOpenSpecDraft` -> `scanOpenSpecChangesFromDir` round-trip
- [ ] Verify cleanly using the verification commands in `proposal.md`
