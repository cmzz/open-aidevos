# Tasks for Change 075b3

- [ ] 1. Extend `packages/db/src/delivery-plan-repo.ts` with `specRunId`, `publishedHeadSha`, `publishedReviewUrl`, nullable `initiatedByUserId` + `initiatedBySubject`, and `findItemsByRunId` matching `spec_run_id OR impl_run_id`, and remove `FALLBACK_USER_ID` in `apps/control-plane/src/delivery-plan-routes.ts`.
- [ ] 2. Separate `spec_pr_published` / `spec_pr_merged` from implementation `pr_attested` / `pr_merged` in `apps/control-plane/src/delivery-plan-orchestrator.ts`, persist durable `publishedHeadSha`/`publishedReviewUrl`, block wave unlock when any dependency SHA is null, forward requirement body and `pinnedUpstreamRefs` via `spec-authoring-lifecycle.ts`, and add tests in `delivery-plan-orchestrator.test.ts`.
- [ ] 3. Align `TokenBudgetTracker` SQL column name to `tokens_used` in `apps/control-plane/src/observability.ts` and `observability.test.ts`.
- [ ] 4. Update `packages/openspec/src/docs-guard.test.ts` for `0.3.1` Helm parity and `apps/worker/src/` private-model scanning, then verify with `pnpm build`, `pnpm typecheck`, and tests for `db`, `openspec`, and `control-plane`.
