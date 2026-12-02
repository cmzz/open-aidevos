# Tasks: 046-independent-spec-auditor-cross-review

- [ ] Upgrade `packages/coder/src/cross-model-review.ts` (`criteriaVerdicts`, `antiLazinessChecks`, robust reverse-order CLI stdout JSON extraction, expanded `inferModelFamily`, same-CLI heterogeneous model support, and fail-closed criteria/fail-open enforcement).
- [ ] Expand `packages/coder/src/cross-model-review.test.ts` covering realistic CLI stdout, heterogeneous same-CLI models, self-review blocking, and fail-closed `criteriaVerdicts` / `failOpenRisksFound` rejection.
- [ ] Add `apps/worker/src/spec-auditor.ts` (`buildSpecAuditorMissionPrompt`, `formatSpecAuditorFeedback`, `resolveReviewerModel`) and `apps/worker/src/spec-auditor.test.ts`.
- [ ] Update `templates/workflows/cross-model-hardening.yaml` with build-first `verify` commands and `maxLoops: 2`, `timeoutSeconds: 600` for `cross_review`.
- [ ] Verify with `pnpm build`, `pnpm typecheck`, `pnpm --filter @aidevos-open/coder test`, and `pnpm --filter @aidevos-open/worker test`.
