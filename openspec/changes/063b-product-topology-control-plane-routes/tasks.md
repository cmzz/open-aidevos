# Tasks: 063b-product-topology-control-plane-routes

## Implementation Tasks
- [ ] Implement RBAC-guarded `/api/v1/products/*` routes in `apps/control-plane/src/product-routes.ts` using `ProductRepository` and `validateProductTopologyDag`.
- [ ] Register product routes in `apps/control-plane/src/app.ts` (wiring `PgProductRepository` in Postgres mode and `InMemoryProductRepository` in memory mode, following the same pattern as `settings-routes.ts` and `tracker-routes.ts`).
- [ ] Add comprehensive route, cycle rejection, cross-org isolation, and RBAC tests in `apps/control-plane/src/product-routes.test.ts`.

## Verification
- `pnpm --filter @aidevos-open/control-plane... build`
- `pnpm --filter @aidevos-open/control-plane typecheck`
- `pnpm --filter @aidevos-open/control-plane test`
