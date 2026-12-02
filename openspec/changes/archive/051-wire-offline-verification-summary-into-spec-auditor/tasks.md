# Tasks: 051-wire-offline-verification-summary-into-spec-auditor

- [ ] Enrich `isCrossReviewClaim` in `apps/control-plane/src/app.ts` (`POST /api/v1/worker/claim`) with the current generation's `verify-*` evidence as `offlineVerificationSummary`.
- [ ] Forward `task.input.offlineVerificationSummary` into `buildSpecAuditorMissionPrompt` in `apps/worker/src/index.ts`.
- [ ] Add unit tests in `apps/control-plane/src/batch-override.test.ts` and `apps/worker/src/cross-review-wiring.test.ts`.
- [ ] Run `pnpm build`, `pnpm typecheck`, `pnpm --filter @aidevos-open/control-plane test`, and `pnpm --filter @aidevos-open/worker test`.
