# Change 075b3a: Align `daily_token_usage.tokens_used`, Docs Guard `0.3.1` Parity & Rework Workdir Permissions

## Context & Problem Statement
Three compact `v0.3.1` fixes are needed immediately before cutting the release:
1. **`daily_token_usage` Column Mismatch (`apps/control-plane/src/observability.ts`, `apps/control-plane/src/observability.test.ts`)**: `TokenBudgetTracker.recordUsageDurable` and `getDailyUsageDurable` query column `tokens` instead of `tokens_used` defined in `packages/db/migrations/0010_v031_hardening.sql`.
2. **Docs Guard `0.3.1` Parity & Worker Private-Model Guard (`packages/openspec/src/docs-guard.test.ts`)**: `075c` bumped Helm Chart/images to `0.3.1` (`open-aidevos-sandbox-node-codex:0.3.1`), and `075a` removed private `auto/gpt-`/`1zheai/` model fallbacks from `apps/worker/src/`. `docs-guard.test.ts` must assert `0.3.1` Helm parity and scan `apps/worker/src/` alongside `apps/control-plane/src/` and `apps/web/src/`.
3. **Rework Worktree Write Permissions (`apps/worker/src/index.ts`)**: `restorePreviousGenerationCandidate()` checks out `g-1` candidate files after `makeTreeMode(workdir, true)`, leaving restored files `0644` owned by `root` so non-root sandbox agents (`uid 10001`) fail `apply_patch` writes on `g2`/`g3` rework. Calling `makeTreeMode(workdir, true)` immediately after `restorePreviousGenerationCandidate()` restores sandbox writability.

## Proposed Changes
1. **Fix `daily_token_usage.tokens_used` (`apps/control-plane/src/observability.ts`, `apps/control-plane/src/observability.test.ts`)**:
   - Update `recordUsageDurable` SQL to `INSERT INTO daily_token_usage (org_id, usage_day, tokens_used, updated_at) VALUES ($1, $2, $3, now()) ON CONFLICT (org_id, usage_day) DO UPDATE SET tokens_used = daily_token_usage.tokens_used + EXCLUDED.tokens_used, updated_at = now()`.
   - Update `getDailyUsageDurable` SQL to `SELECT tokens_used FROM daily_token_usage WHERE org_id = $1 AND usage_day = $2`.
   - Update the mock-PG unit test in `apps/control-plane/src/observability.test.ts` to assert `tokens_used`.
2. **Docs Guard `0.3.1` Parity & Worker Scan (`packages/openspec/src/docs-guard.test.ts`)**:
   - Update Helm chart/image version assertions from `0.3.0` to `0.3.1` (`version: 0.3.1`, `appVersion: "0.3.1"`, `open-aidevos-control-plane:0.3.1`, `open-aidevos-worker:0.3.1`, `open-aidevos-sandbox-node-codex:0.3.1`).
   - Add `apps/worker/src` to the source directories scanned for forbidden internal model strings (`1zheai/`, `auto/gpt-`).
3. **Fix Rework File Permissions (`apps/worker/src/index.ts`)**:
   - Right after `reworkBaseRestored = restorePreviousGenerationCandidate(...)`, call `makeTreeMode(workdir, true)` (before restricting `authorSpecDirectory` if applicable) so restored candidate files remain writable by the non-root coding agent sandbox.

## Target Paths
- `apps/control-plane/src/observability.ts`
- `apps/control-plane/src/observability.test.ts`
- `packages/openspec/src/docs-guard.test.ts`
- `apps/worker/src/index.ts`

## Verification
- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/openspec test`
- `pnpm --filter @aidevos-open/worker test`
- `pnpm --filter @aidevos-open/control-plane test`

## Acceptance Criteria
- [ ] `TokenBudgetTracker` queries `daily_token_usage.tokens_used` matching `0010_v031_hardening.sql` and `observability.test.ts` verifies it.
- [ ] `packages/openspec/src/docs-guard.test.ts` passes with `0.3.1` Helm chart/image assertions and scans `apps/worker/src/` for zero `1zheai/` or `auto/gpt-` strings.
- [ ] `apps/worker/src/index.ts` calls `makeTreeMode(workdir, true)` after `restorePreviousGenerationCandidate(...)`.
- [ ] `pnpm build`, `pnpm typecheck`, and unit tests for `openspec`, `worker`, and `control-plane` all pass cleanly.

## Security & Architecture Invariants
- Zero-secret sandbox invariant preserved: `makeTreeMode` operates strictly inside the task worktree with zero secrets present.
