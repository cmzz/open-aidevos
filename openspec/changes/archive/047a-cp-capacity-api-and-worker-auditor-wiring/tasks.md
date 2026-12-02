# Tasks: 047a-cp-capacity-api-and-worker-auditor-wiring

- [ ] Implement org-scoped `GET /api/v1/capacity` in `apps/control-plane/src/app.ts` returning `{ quotaPolicies, activeRuns, queuedRuns, activeLocks }`, and enrich `cross_review` claim context with implementer backend/model metadata.
- [ ] Wire `buildSpecAuditorMissionPrompt`, `formatSpecAuditorFeedback`, and `resolveReviewerModel` into `cross_review` in `apps/worker/src/index.ts` with `requireHeterogeneousModel: true`.
- [ ] Add `apps/control-plane/src/capacity-api.test.ts` and `apps/worker/src/cross-review-wiring.test.ts`.
- [ ] Verify with `pnpm build`, `pnpm typecheck`, `pnpm --filter @aidevos-open/control-plane test`, and `pnpm --filter @aidevos-open/worker test`.
