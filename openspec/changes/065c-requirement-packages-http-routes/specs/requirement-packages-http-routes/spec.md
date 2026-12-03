# Spec: requirement-packages-http-routes

## ADDED Requirements

### Requirement: RBAC-Guarded Requirement Package HTTP API
The Control Plane SHALL expose `/api/v1/delivery-spec`, `/api/v1/packages/*`, and `/api/v1/requirements/*` backed by `RequirementRepository` and `ObjectStore` with zero anonymous access.

#### Scenario: Anonymous context request is rejected while capability token succeeds
- **GIVEN** an uploaded requirement snapshot `S1`
- **WHEN** an unauthenticated caller requests `GET /api/v1/requirements/:slug/snapshots/:snapshotId/context`
- **THEN** the API returns HTTP `401`
- **AND** a request carrying a valid minted <=15m capability token returns HTTP `200` with `Cache-Control: private, no-store`.
