# Tasks: 065b-requirement-packages-api-and-context

## Implementation Tasks
- [ ] Implement lenient package validator, Markdown section parser/diff, anti-injection review context builder, and <=15m HMAC context token helpers in `apps/control-plane/src/product-delivery-lint.ts`.
- [ ] Implement RBAC-guarded `/api/v1/delivery-spec`, `/api/spec`, `/api/v1/packages/*`, and `/api/v1/requirements/*` routes in `apps/control-plane/src/requirement-routes.ts` backed by `RequirementRepository` and `ObjectStore`.
- [ ] Register requirement routes in `apps/control-plane/src/app.ts` (wiring `PgRequirementRepository` in Postgres mode and `InMemoryRequirementRepository` in memory mode).
- [ ] Add comprehensive route, validation, CAS/idempotency, confirmation, comment/defect attachment, context capability token, cross-org isolation, and RBAC tests in `apps/control-plane/src/requirement-routes.test.ts`.

## Verification
- `pnpm --filter @aidevos-open/control-plane... build`
- `pnpm --filter @aidevos-open/control-plane typecheck`
- `pnpm --filter @aidevos-open/control-plane test`
