# Proposal: 063a-product-topology-schema-contracts-and-dag

## Summary
Introduce the database, contracts, topological DAG validator, and repository foundation for the **Multi-System / Multi-Repo Product Topology Registry** (Part A of `063`), with **zero breaking changes** to existing single-repo workflows:
- Add `0006_product_topology.sql` creating `products`, `product_projects`, and `product_repo_edges` with composite `(org_id, ...)` PKs/FKs, `FORCE ROW LEVEL SECURITY`, and `aidevos_app` grants.
- Add Zod schemas and TypeScript types in `packages/contracts/src/index.ts`.
- Add deterministic Kahn's DAG cycle validator and wave planner in `packages/orchestration/src/product-topology.ts` with unit tests.
- Add `PgProductRepository` (and in-memory harness) in `packages/db/src/product-repo.ts` with CRUD and RLS tests.

## Target Paths
- `packages/db/migrations/0006_product_topology.sql`
- `packages/contracts/src/index.ts`
- `packages/orchestration/src/product-topology.ts`
- `packages/orchestration/src/index.ts`
- `packages/orchestration/src/product-topology.test.ts`
- `packages/db/src/product-repo.ts`
- `packages/db/src/index.ts`
- `packages/db/src/product-repo.test.ts`
- `packages/db/src/schema.test.ts`

## Non-Goals
- Does NOT wire Control Plane HTTP routes yet (handled immediately in `063b-product-topology-control-plane-routes`).
- Does NOT add any required `product_id` column to `projects` or any billing/commercialization fields.

## Acceptance Criteria
1. `0006_product_topology.sql` creates `products`, `product_projects`, and `product_repo_edges` with `ENABLE ROW LEVEL SECURITY`, `FORCE ROW LEVEL SECURITY`, and `aidevos_app` grants matching `0005_review_comments.sql`.
2. `validateProductTopologyDag` in `packages/orchestration/src/product-topology.ts` rejects self-loops, multi-hop cycles (`PRODUCT_TOPOLOGY_CYCLE`), and unknown member references (`PRODUCT_TOPOLOGY_UNKNOWN_MEMBER`), and computes deterministic lexicographically ordered topological waves.
3. `PgProductRepository` executes all queries via org-scoped transactions and supports create/list/get/update product, upsert/remove project member, and atomic edge replacement.
4. Scoped package typecheck, tests, and build pass cleanly with zero regressions.
