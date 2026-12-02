# Proposal: Section-Scoped Verification Command Parser in OpenSpec Scanner

## Context
During real self-bootstrapping of OpenSpec `024`, `packages/openspec/src/repo-scanner.ts` scraped backtick-wrapped shell commands (`pnpm ...`) across the entire `proposal.md` document instead of scoping extraction to the `## Verification Commands` section. As a result, documentation references mentioned inside `## Context` or `## Acceptance Criteria` were erroneously executed inside the offline `--network=none` verifier sandbox.

## Scope & Target Paths
- `packages/openspec/src/repo-scanner.ts`
- `packages/openspec/src/repo-scanner.test.ts`

## Acceptance Criteria
1. In `packages/openspec/src/repo-scanner.ts`, extract `verificationCommands` strictly from the `## Verification Commands` (or `## Verification`) Markdown section whenever that heading is present in `proposal.md` (stopping at the next `## ` heading), ignoring any backtick command mentions inside `## Context`, `## Scope`, or `## Acceptance Criteria`.
2. Preserve backward compatibility: if no `## Verification` heading exists, fall back cleanly to existing command extraction behavior so legacy minimal proposals continue to parse.
3. Add a clean, readable Vitest unit test in `packages/openspec/src/repo-scanner.test.ts` proving that a proposal mentioning prose shell commands in `## Acceptance Criteria` only emits the commands explicitly listed under `## Verification Commands`.
4. All `@aidevos-open/openspec` typechecks and unit tests pass cleanly with zero regressions on all existing repository OpenSpecs.

## Verification Commands
- `pnpm --filter @aidevos-open/contracts build`
- `pnpm --filter @aidevos-open/openspec typecheck`
- `pnpm --filter @aidevos-open/openspec test`
