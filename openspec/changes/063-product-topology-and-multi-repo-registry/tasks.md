# Tasks: 063-product-topology-and-multi-repo-registry

## Implementation Tasks
- [ ] Create `packages/db/migrations/0006_product_topology.sql` defining `products`, `product_projects`, and `product_repo_edges` with composite `(org_id, ...)` keys, `FORCE ROW LEVEL SECURITY` policies, and `aidevos_app` grants.
- [ ] Add Zod schemas and TypeScript types for `Product`, `ProductMember`, `ProductRepoEdge`, `ProductTopology`, and `ProductVersionPolicy` in `packages/contracts/src/index.ts`.
- [ ] Implement deterministic Kahn DAG cycle validator and wave planner in `packages/orchestration/src/product-topology.ts` (exported from `packages/orchestration/src/index.ts`) with unit tests in `packages/orchestration/src/product-topology.test.ts`.
- [ ] Implement `PgProductRepository` (and in-memory fallback if used by Control Plane unit harness) in `packages/db/src/product-repo.ts` (exported from `packages/db/src/index.ts`) with RLS isolation and CRUD tests in `packages/db/src/product-repo.test.ts`.
- [ ] Implement RBAC-guarded `/api/v1/products/*` routes in `apps/control-plane/src/product-routes.ts`, register them in `apps/control-plane/src/index.ts`, and add API contract + cycle rejection + RBAC tests in `apps/control-plane/src/product-routes.test.ts`.

## Verification
- `pnpm typecheck`
- `pnpm test`
- `pnpm build`
