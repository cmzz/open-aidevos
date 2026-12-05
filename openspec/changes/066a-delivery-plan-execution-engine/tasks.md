# Tasks: 066a-delivery-plan-execution-engine

- [ ] Extend `packages/db/src/issue-intake-repo.ts` to include `'product_requirement'` in `IssueIntakeSourceKind` and persist/read `deliveryPlanItemId`.
- [ ] Extend `packages/db/src/delivery-plan-repo.ts` with `updatePlanItem`, `updatePlanState`, `findItemsByRunId`, `findItemsByIssueIntakeId`, and batch-loaded `listPlans`; add unit tests in `packages/db/src/delivery-plan-repo.test.ts`.
- [ ] Implement `apps/control-plane/src/delivery-plan-orchestrator.ts` for Wave 1 dispatch, upstream SHA pinning, `on_pr_merged`/`on_pr_attested` wave unlocking, partial failure handling, and idempotent plan advancement.
- [ ] Wire `DeliveryPlanOrchestrator` into `apps/control-plane/src/delivery-plan-routes.ts` (including `POST /api/v1/delivery-plans/:planId/advance`) and `apps/control-plane/src/app.ts` (PR publish attestation and `review_merged` webhook hooks).
- [ ] Add comprehensive orchestrator and route tests in `apps/control-plane/src/delivery-plan-orchestrator.test.ts` and verify build, typecheck, and tests pass.
