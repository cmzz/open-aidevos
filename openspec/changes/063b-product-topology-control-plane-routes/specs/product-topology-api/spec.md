# Spec: product-topology-api

## ADDED Requirements

### Requirement: RBAC-Guarded Product Topology HTTP API
The Control Plane SHALL expose `/api/v1/products/*` endpoints enforcing org isolation and RBAC (`viewer` read, `maintainer`/`owner` write) in both local and `AUTH_MODE=oidc` deployments.

#### Scenario: Viewer can inspect topology but cannot mutate it
- **GIVEN** an authenticated user with role `viewer` in `org-A`
- **WHEN** the user calls `GET /api/v1/products`
- **THEN** the request succeeds with HTTP `200`
- **AND** `POST /api/v1/products` or `PUT /api/v1/products/:id/edges` returns HTTP `403`.

#### Scenario: Cyclic edges are rejected via HTTP 400
- **GIVEN** a product in `org-A` with attached repos `A` and `B`
- **WHEN** a `maintainer` submits `PUT /api/v1/products/:id/edges` with `A -> B` and `B -> A`
- **THEN** the API returns HTTP `400` with error code `PRODUCT_TOPOLOGY_CYCLE` and leaves persisted edges unchanged.
