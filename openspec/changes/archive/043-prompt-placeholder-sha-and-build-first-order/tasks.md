# Tasks: 043-prompt-placeholder-sha-and-build-first-order

- [ ] Replace `"baseSha": "${baseSha}"` inside the example JSON block of `buildInvestigatePrompt` in `packages/issue-intake/src/profile.ts` with `"baseSha": "<40-hex-base-sha>"`.
- [ ] Require `pnpm build` before `pnpm typecheck` and `pnpm test` in `buildAuthorSpecPrompt` in `packages/issue-intake/src/profile.ts`.
- [ ] Add regression tests in `packages/issue-intake/src/triage-templates.test.ts` and `apps/worker/src/issue-roles.test.ts` proving echoed `buildInvestigatePrompt` cannot match `parseTriageReportOutput(..., baseSha)`.
- [ ] Verify with `pnpm build`, `pnpm typecheck`, `pnpm --filter @aidevos-open/issue-intake test`, and `pnpm --filter @aidevos-open/worker test`.
