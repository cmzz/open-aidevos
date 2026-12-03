# Tasks: 065c-requirement-packages-http-routes

## Implementation Tasks
- [ ] Implement RBAC-guarded `/api/v1/delivery-spec`, `/api/spec`, `/api/v1/packages/*`, and `/api/v1/requirements/*` routes in `apps/control-plane/src/requirement-routes.ts` using `RequirementRepository`, `ObjectStore`, and `product-delivery-lint.ts`.
- [ ] Register requirement routes in `apps/control-plane/src/app.ts` (wiring `PgRequirementRepository` in Postgres mode and `InMemoryRequirementRepository` in memory mode).
- [ ] Add route, CAS/idempotency, confirmation, comment, defect attachment, capability token, RBAC, and cross-org isolation tests in `apps/control-plane/src/requirement-routes.test.ts`.

## Verification
- `pnpm --filter @aidevos-open/control-plane... build`
- `pnpm --filter @aidevos-open/control-plane typecheck`
- `pnpm --filter @aidevos-open/control-plane test`
