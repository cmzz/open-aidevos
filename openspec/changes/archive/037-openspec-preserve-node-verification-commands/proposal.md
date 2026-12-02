# Proposal: Preserve `node` and Explicit Verification Commands in `repo-scanner.ts`

## Why
Live 6-gate multi-instance certification (`pnpm verify:fault-gates-live`) uncovered a real regression in `packages/openspec/src/repo-scanner.ts`: when a `proposal.md` declares an explicit `## Verification Commands` section containing `node --test ...` or `node -e "process.exit(0)"` (used by both `compose-demo` and `verify-fault-gates-live`), `extractCommandsFromMarkdown` / `VERIFICATION_COMMAND_PATTERN` filters out `node` commands, leaving `verificationCommands: []` and causing `lintOpenSpec` to reject valid specs with `spec_not_frozen`.

## What Changes
- Update `packages/openspec/src/repo-scanner.ts`:
  - Include `node` in `VERIFICATION_COMMAND_PATTERN` (covering `node --test`, `node -e`, `node scripts/...`).
  - When `proposal.md` declares an explicit `## Verification Commands` / `## Verification` section, extract backtick commands via `extractBacktickTokens` (expanding safe `&&` chains with `expandSafeCommandChain`) without silently dropping valid commands like `node --test` or `node -e "process.exit(0)"`, while leaving `validateVerificationCommands` in `lintOpenSpec` to enforce fail-closed shell metacharacter and allowlist policies.
  - Keep prose outside `## Verification Commands` strictly ignored (preserving `026`'s section-scoping invariant).
- Add unit tests in `packages/openspec/src/repo-scanner.test.ts` verifying `node --test tests/health.test.mjs` and `node -e "process.exit(0)"` inside `## Verification Commands` are extracted cleanly and pass `lintOpenSpec` with `ready: true`.

## Target Paths
- `packages/openspec/src/repo-scanner.ts`
- `packages/openspec/src/repo-scanner.test.ts`

## Acceptance Criteria
- `scanOpenSpecChangesFromDir` extracts `node --test ...` and `node -e "process.exit(0)"` from `## Verification Commands` and produces `lint.ready === true`.
- Prose backtick commands outside `## Verification Commands` remain ignored (`026` regression test continues to pass).
- `pnpm --filter @aidevos-open/openspec build`, `typecheck`, and `test` pass cleanly.

## Verification Commands
- `pnpm --filter @aidevos-open/contracts build`
- `pnpm --filter @aidevos-open/openspec build`
- `pnpm --filter @aidevos-open/openspec typecheck`
- `pnpm --filter @aidevos-open/openspec test`
