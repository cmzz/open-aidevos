# Spec: product-topology

## ADDED Requirements

### Requirement: Org-Isolated Multi-Repo Product Registry
The platform SHALL allow organizations to register logical `products` that aggregate `1..N` existing `projects` (Git repositories) with typed `repo_role` and `contract_paths`, without requiring existing single-repo `projects` to belong to a product.

#### Scenario: Create product and attach multi-repo members
- **GIVEN** an authenticated `maintainer` in organization `org-A` with two registered projects `repo-contract` and `repo-backend`
- **WHEN** the maintainer creates product `checkout-suite` and attaches `repo-contract` (`repoRole: "api-contract"`, `contractPaths: ["openapi/**"]`) and `repo-backend` (`repoRole: "backend"`)
- **THEN** `GET /api/v1/products/:id` returns both members with their roles and contract paths
- **AND** existing single-repo projects not attached to any product continue operating with zero regression.

#### Scenario: Cross-organization isolation under FORCE RLS
- **GIVEN** product `checkout-suite` exists in `org-A`
- **WHEN** a user authenticated in `org-B` queries `GET /api/v1/products` or `GET /api/v1/products/:id`
- **THEN** `org-B` receives zero records from `org-A` (HTTP `404` on direct ID lookup) enforced by PostgreSQL `FORCE ROW LEVEL SECURITY`.

### Requirement: Acyclic Cross-Repo Dependency Topology
The platform SHALL validate directed dependency edges (`product_repo_edges`) within a product using Kahn's topological sort and deterministically compute dependency waves.

#### Scenario: Valid acyclic topology computes deterministic waves
- **GIVEN** product `checkout-suite` has members `repo-contract`, `repo-backend`, and `repo-web`
- **WHEN** the maintainer registers edges `repo-contract -> repo-backend` and `repo-backend -> repo-web`
- **THEN** the platform persists the edges and returns deterministic waves `[["repo-contract"], ["repo-backend"], ["repo-web"]]`.

#### Scenario: Cyclic dependency is rejected fail-closed
- **GIVEN** product `checkout-suite` has edge `repo-contract -> repo-backend`
- **WHEN** a client attempts to add edge `repo-backend -> repo-contract` (or a self-loop `repo-contract -> repo-contract`)
- **THEN** the API rejects the request with HTTP `400` and error code `PRODUCT_TOPOLOGY_CYCLE`, leaving persisted edges unchanged.

### Requirement: Role-Based Access Control on Product Topology
The platform SHALL enforce RBAC on all product topology endpoints in both local and `AUTH_MODE=oidc` deployments.

#### Scenario: Viewer can inspect topology but cannot mutate it
- **GIVEN** an authenticated user with role `viewer` in `org-A`
- **WHEN** the user calls `GET /api/v1/products`
- **THEN** the request succeeds with HTTP `200`
- **AND** when the same user calls `POST /api/v1/products` or `PUT /api/v1/products/:id/edges`, the request is rejected with HTTP `403`.
