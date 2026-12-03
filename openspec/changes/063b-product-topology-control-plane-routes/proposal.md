# Proposal: 063b-product-topology-control-plane-routes

## Summary
Wire the RBAC-protected Control Plane HTTP API (`/api/v1/products/*`) on top of `063a-product-topology-schema-contracts-and-dag` (`PgProductRepository`, `ProductSchema`, `validateProductTopologyDag`), enabling organizations to manage multi-repo products, attach/detach repositories with roles and contract paths, and validate/persist acyclic dependency edges with deterministic wave calculation.

## Target Paths
- `apps/control-plane/src/product-routes.ts`
- `apps/control-plane/src/index.ts`
- `apps/control-plane/src/product-routes.test.ts`

## Design & Requirements
1. **Routes (`apps/control-plane/src/product-routes.ts`)**:
   - `GET /api/v1/products` (`viewer`+): list org products (`?includeArchived=true`, `?businessLine=...`, `?q=...`) with `memberCount`.
   - `POST /api/v1/products` (`maintainer`+): create product (`409` on duplicate slug in org).
   - `GET /api/v1/products/:productId` (`viewer`+): return full `ProductTopology` (`{ product, members, edges, waves }`, `404` if not in org).
   - `PATCH /api/v1/products/:productId` (`maintainer`+): update product metadata, `versionPolicy`, `settings`, `archived`.
   - `PUT /api/v1/products/:productId/projects/:projectId` (`maintainer`+): attach/update project membership (`repoRole`, `contractPaths`, `defaultWorkflowSlug`).
   - `DELETE /api/v1/products/:productId/projects/:projectId` (`maintainer`+): detach project (cascades incident edges).
   - `PUT /api/v1/products/:productId/edges` (`maintainer`+): validate via `validateProductTopologyDag` and atomically replace edges (`400 PRODUCT_TOPOLOGY_CYCLE` on cycles, `400 PRODUCT_TOPOLOGY_UNKNOWN_MEMBER` on unattached repo).
2. **Auth & Isolation**:
   - Reuse existing Fastify auth & RBAC guards (`viewer` read, `maintainer`/`owner` write) and org-scoped repository transactions; never fall back to `x-tenant-id` or `default` org in `AUTH_MODE=oidc`.
3. **Tests (`apps/control-plane/src/product-routes.test.ts`)**:
   - Cover product CRUD, duplicate slug `409`, member attach/detach, acyclic wave calculation, cycle rejection (`400 PRODUCT_TOPOLOGY_CYCLE`), unknown member rejection (`400 PRODUCT_TOPOLOGY_UNKNOWN_MEMBER`), cross-org isolation (`404`), and RBAC (`viewer` `200` GET / `403` POST/PUT).

## Acceptance Criteria
1. All `/api/v1/products/*` routes work end-to-end with `PgProductRepository` and `InMemoryProductRepository`.
2. `pnpm typecheck`, `pnpm test`, and `pnpm build` pass across the entire monorepo with zero regressions.
