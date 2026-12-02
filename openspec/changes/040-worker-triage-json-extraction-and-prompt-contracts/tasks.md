# Tasks: 040-worker-triage-json-extraction-and-prompt-contracts

- [ ] Update `buildInvestigatePrompt` and `buildAuthorSpecPrompt` in `packages/issue-intake/src/profile.ts` with explicit `TriageReport` JSON output schema and OpenSpec Anti-Slop layout contract.
- [ ] Update `parseTriageReportOutput` in `apps/worker/src/issue-roles.ts` to extract fenced or balanced-brace JSON `TriageReport` objects from realistic coding CLI stdout while remaining strictly fail-closed on invalid schema or `baseSha` mismatch.
- [ ] Add unit tests in `packages/issue-intake/src/triage-templates.test.ts` and `apps/worker/src/issue-roles.test.ts` covering the updated prompts and realistic `codex exec` stdout parsing + fail-closed error cases.
- [ ] Verify with `pnpm build`, `pnpm typecheck`, `pnpm --filter @aidevos-open/issue-intake test`, and `pnpm --filter @aidevos-open/worker test`.
