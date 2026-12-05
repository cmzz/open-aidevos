# Tasks for Change 075b3b

- [ ] 1. Extend `packages/db/src/delivery-plan-repo.ts` with `specRunId`, `publishedHeadSha`, `publishedReviewUrl`, nullable `initiatedByUserId` + `initiatedBySubject`, and `findItemsByRunId` matching `spec_run_id OR impl_run_id`.
- [ ] 2. Remove `FALLBACK_USER_ID` in `apps/control-plane/src/delivery-plan-routes.ts` using nullable `initiatedByUserId` + `initiatedBySubject`.
- [ ] 3. Separate Spec PR vs Implementation PR lifecycle, persist durable `publishedHeadSha`/`publishedReviewUrl`, block wave unlock when dependency SHA is null, and embed requirement snapshot markdown in `apps/control-plane/src/delivery-plan-orchestrator.ts` and `apps/control-plane/src/spec-authoring-lifecycle.ts`.
- [ ] 4. Add unit tests in `apps/control-plane/src/delivery-plan-orchestrator.test.ts` and verify with `pnpm build`, `pnpm typecheck`, `pnpm --filter @aidevos-open/db test`, and `pnpm --filter @aidevos-open/control-plane test`.
