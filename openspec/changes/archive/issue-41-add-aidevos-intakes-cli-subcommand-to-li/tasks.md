# Tasks: Project Issue Intake Listing

- [ ] Add `aidevos intakes <projectId>` to the CLI help output.
- [ ] Implement missing-project validation with exact stderr usage text and exit code `2`.
- [ ] Implement the authenticated JSON GET request to `/api/v1/projects/<projectId>/issue-intakes`.
- [ ] Preserve JSON stdout and `res.ok`-derived exit codes for successful and failed responses.
- [ ] Extend `packages/openspec/src/cli-smoke.test.ts` for help discoverability and missing-argument behavior.
- [ ] Verify with `pnpm typecheck`, `pnpm test`, and `pnpm build`.
