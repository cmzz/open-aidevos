# Tasks: 042-strip-nul-bytes-from-lint-spec-and-pg-jsonb

- [ ] Omit NUL-delimited `rawDiffZ` from persisted `output.lintSpec` and `output.logs` in `apps/worker/src/index.ts` while preserving `passed`, `exitCode`, `gates`, and `violations`.
- [ ] Add and export `serializePgJsonb` in `packages/db/src/orchestration-repo.ts` to recursively strip `\u0000` NUL characters before `JSON.stringify`, and use it on `JSONB` column writes in `orchestration-repo.ts`.
- [ ] Add regression tests in `apps/worker/src/issue-roles.test.ts` and `packages/db/src/orchestration-repo.test.ts` asserting zero `\u0000` sequences in `lint_spec` completion payloads and `serializePgJsonb` output.
- [ ] Verify with `pnpm build`, `pnpm typecheck`, `pnpm --filter @aidevos-open/db test`, and `pnpm --filter @aidevos-open/worker test`.
