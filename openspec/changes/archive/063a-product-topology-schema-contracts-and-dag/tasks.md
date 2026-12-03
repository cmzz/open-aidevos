# Tasks: 063a-product-topology-schema-contracts-and-dag

## Implementation Tasks
- [ ] Create `packages/db/migrations/0006_product_topology.sql` defining `products`, `product_projects`, and `product_repo_edges` with composite `(org_id, ...)` keys, `FORCE ROW LEVEL SECURITY` policies, and `aidevos_app` grants.
- [ ] Add Zod schemas and TypeScript types for `Product`, `ProductMember`, `ProductRepoEdge`, `ProductTopology`, and `ProductVersionPolicy` in `packages/contracts/src/index.ts`.
- [ ] Implement deterministic Kahn DAG cycle validator and wave planner in `packages/orchestration/src/product-topology.ts` (exported from `packages/orchestration/src/index.ts`) with unit tests in `packages/orchestration/src/product-topology.test.ts`.
- [ ] Implement `PgProductRepository` and `InMemoryProductRepository` in `packages/db/src/product-repo.ts` (exported from `packages/db/src/index.ts`) with unit/RLS tests in `packages/db/src/product-repo.test.ts`.
- [ ] Update `packages/db/src/schema.test.ts` to include `0006_product_topology.sql` and verify the updated 24-table `FORCE RLS` and zero-billing schema invariants.

## Verification
- `pnpm --filter @aidevos-open/db... --filter @aidevos-open/orchestration... build`
- `pnpm --filter @aidevos-open/contracts --filter @aidevos-open/orchestration --filter @aidevos-open/db typecheck`
- `pnpm --filter @aidevos-open/orchestration --filter @aidevos-open/db test`
