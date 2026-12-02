# OpenSpec Change: 042-strip-nul-bytes-from-lint-spec-and-pg-jsonb

## Why

Live end-to-end PostgreSQL 16 dogfooding of real Gitea Issue #41 (`investigate -> post_triage -> author_spec -> verify_spec`) passed `investigate`, posted the real Triage Card on Gitea Issue #41, authored the path-locked OpenSpec, and passed all 6 offline Anti-Slop gates in `verify_spec` — and then uncovered a PostgreSQL 16 `JSONB` serialization crash (`SQLSTATE 22P05: unsupported Unicode escape sequence: \u0000 cannot be converted to text`):

1. `executeLintSpecVerification` returns `LintSpecVerificationReport` including `rawDiffZ` (raw NUL-delimited output from `git diff --raw -z`).
2. `apps/worker/src/index.ts` sends `output: { lintSpec: report, ..., logs: JSON.stringify(report) }` to `POST /api/v1/worker/complete`, embedding literal `\u0000` NUL characters in JSON strings.
3. PostgreSQL 16 `JSONB` strictly rejects `\u0000` in text/jsonb payloads, causing `completeTaskFenced` in `packages/db/src/orchestration-repo.ts` to fail with HTTP 500 (`22P05`).

## What Changes

1. **Worker (`apps/worker/src/index.ts`)**:
   - In the `role === 'lint_spec'` completion handler, omit NUL-delimited `rawDiffZ` from the persisted `lintSpec` and `logs` payload (persist `{ passed: report.passed, exitCode: report.exitCode, gates: report.gates, violations: report.violations }` — strictly free of `\0` / `\u0000` characters).
2. **Defense-in-depth PostgreSQL JSONB sanitizer (`packages/db/src/orchestration-repo.ts`)**:
   - Export a small pure helper `serializePgJsonb(value: unknown): string` that recursively strips/removes `\u0000` NUL characters from all string values (and keys) before calling `JSON.stringify(...)` (so no worker output, command log, or metadata containing a NUL byte can ever crash Postgres `JSONB` writes with `22P05`).
   - Use `serializePgJsonb(...)` when serializing `output_json` (and any `JSON.stringify` into `JSONB` columns inside `orchestration-repo.ts`, including `completeTaskFenced` and `insertEvidence`).
3. **Regression Tests (`apps/worker/src/issue-roles.test.ts` and `packages/db/src/orchestration-repo.test.ts`)**:
   - In `apps/worker/src/issue-roles.test.ts`: assert that the `lint_spec` `/worker/complete` payload (`output.lintSpec` and `output.logs`, and the entire serialized JSON body) contains zero `\u0000` / NUL bytes while preserving `passed`, `exitCode`, `gates`, and `violations`.
   - In `packages/db/src/orchestration-repo.test.ts`: test `serializePgJsonb` strips NUL bytes (`\u0000`) from nested strings, arrays, and keys, producing valid Postgres-safe JSON with zero `\\u0000` sequences.

## Acceptance Criteria

1. `lint_spec` worker completion payloads (`output.lintSpec`, `output.logs`, and the full POST body) never contain `\u0000` / NUL characters, while still preserving `passed`, `exitCode`, `gates`, and `violations`.
2. `serializePgJsonb` in `packages/db/src/orchestration-repo.ts` removes all `\u0000` characters recursively from strings and keys before `JSON.stringify`, and is used for `JSONB` writes in `orchestration-repo.ts`.
3. Regression tests in `apps/worker/src/issue-roles.test.ts` and `packages/db/src/orchestration-repo.test.ts` verify zero `\u0000` bytes in both worker payloads and PG JSONB serialization.
4. `pnpm build`, `pnpm typecheck`, `pnpm --filter @aidevos-open/db test`, and `pnpm --filter @aidevos-open/worker test` pass cleanly.

## Target Paths

- `apps/worker/src/index.ts`
- `apps/worker/src/issue-roles.test.ts`
- `packages/db/src/orchestration-repo.ts`
- `packages/db/src/orchestration-repo.test.ts`

## Verification Commands

- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/db test`
- `pnpm --filter @aidevos-open/worker test`
