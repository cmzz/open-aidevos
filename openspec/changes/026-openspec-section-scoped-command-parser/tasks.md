# Tasks: 026-openspec-section-scoped-command-parser

- [ ] Scope `verificationCommands` extraction in `packages/openspec/src/repo-scanner.ts` to the `## Verification Commands` / `## Verification` section when present, with legacy fallback when absent.
- [ ] Add a Vitest unit test in `packages/openspec/src/repo-scanner.test.ts` confirming prose command references outside `## Verification Commands` are ignored.
- [ ] Run `@aidevos-open/contracts` build and `@aidevos-open/openspec` typecheck + test cleanly.
