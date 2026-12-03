# Spec: product-topology-core

## ADDED Requirements

### Requirement: Org-Isolated Multi-Repo Product Schema & Repository
The platform SHALL persist logical `products`, typed `product_projects` members, and directed `product_repo_edges` under PostgreSQL `FORCE ROW LEVEL SECURITY`, without requiring existing `projects` to belong to a product.

#### Scenario: Product repository enforces org isolation and zero single-repo regression
- **GIVEN** `products`, `product_projects`, and `product_repo_edges` are migrated via `0006_product_topology.sql`
- **WHEN** `org-A` creates a product and attaches two projects with roles `api-contract` and `backend`
- **THEN** `org-B` sees zero products from `org-A` and unattached single-repo projects remain unaffected.

### Requirement: Deterministic Acyclic Topology Validation
The platform SHALL validate `product_repo_edges` via Kahn's topological sort and reject cycles or unknown members fail-closed.

#### Scenario: Valid DAG computes deterministic waves and cycles are rejected
- **GIVEN** members `repo-contract`, `repo-backend`, and `repo-web`
- **WHEN** edges `repo-contract -> repo-backend -> repo-web` are validated
- **THEN** waves `[["repo-contract"], ["repo-backend"], ["repo-web"]]` are returned
- **AND** adding `repo-web -> repo-contract` or a self-loop returns `ok: false` with `code: "PRODUCT_TOPOLOGY_CYCLE"`.
