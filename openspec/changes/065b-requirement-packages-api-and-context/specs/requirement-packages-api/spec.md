# Spec: requirement-packages-api

## ADDED Requirements

### Requirement: Lenient Package Validation, Upload & Snapshot Lifecycle API
The Control Plane SHALL expose `/api/v1/delivery-spec`, `/api/v1/packages/validate`, `/api/v1/packages/upload`, and `/api/v1/requirements/*` routes backed by `ObjectStore` and `RequirementRepository` with strict RBAC and zero anonymous routes.

#### Scenario: Idempotent upload, CAS conflict, and confirmation reset
- **GIVEN** an authenticated `maintainer` in `org-A` with a registered product
- **WHEN** the maintainer uploads a valid PRD + Demo package with `requestId = R1`
- **THEN** the API stores files in `ObjectStore`, persists immutable snapshot `S1`, and replays `S1` idempotently on identical `R1`
- **AND** after confirming `S1`, uploading `S2` with `baseSnapshotId = S1` resets `confirmedSnapshotId` to `null`.

### Requirement: Secure Agent Context Export
The Control Plane SHALL reject unauthenticated access to requirement context endpoints and support only authenticated Session/OIDC/PAT callers or short-TTL (<= 15m) signed capability tokens bound to exact `(orgId, snapshotId, snapshotSha)`.

#### Scenario: Context export enforces auth and anti-injection framing
- **GIVEN** snapshot `S1` with an accepted (`【采纳】`) section comment
- **WHEN** an unauthenticated caller requests `GET /api/v1/requirements/:slug/snapshots/:snapshotId/context`
- **THEN** the API responds with HTTP `401`
- **AND** when called with a valid minted context token, the API responds `200` with `Cache-Control: private, no-store`, the accepted comment summary, and an explicit data-boundary anti-injection notice.
