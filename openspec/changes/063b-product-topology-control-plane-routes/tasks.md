# Tasks: 063b-product-topology-control-plane-routes

## Implementation Tasks
- [ ] Implement RBAC-guarded `/api/v1/products/*` routes in `apps/control-plane/src/product-routes.ts` using `ProductRepository` and `validateProductTopologyDag`.
- [ ] Register product routes in `apps/control-plane/src/index.ts` (wiring `PgProductRepository` in Postgres mode and `InMemoryProductRepository` in memory mode).
- [ ] Add comprehensive route, cycle rejection, cross-org isolation, and RBAC tests in `apps/control-plane/src/product-routes.test.ts`.

## Verification
- `pnpm typecheck`
- `pnpm test`
- `pnpm build`
