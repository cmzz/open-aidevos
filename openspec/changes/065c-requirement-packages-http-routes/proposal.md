# Proposal: 065c-requirement-packages-http-routes

## Summary
Wire the RBAC-guarded Product Delivery & Requirements HTTP routes (`/api/v1/delivery-spec`, `/api/spec`, `/api/v1/packages/*`, `/api/v1/requirements/*`) in `apps/control-plane/src/requirement-routes.ts` and `apps/control-plane/src/app.ts` on top of `RequirementRepository` (`065a`), `ObjectStore`, and `product-delivery-lint.ts` (`065b`), with zero anonymous routes.

## Target Paths
- `apps/control-plane/src/requirement-routes.ts`
- `apps/control-plane/src/app.ts`
- `apps/control-plane/src/requirement-routes.test.ts`

## Design & Requirements
1. **Routes (`apps/control-plane/src/requirement-routes.ts` registered in `apps/control-plane/src/app.ts`)**:
   - Wire `PgRequirementRepository` in Postgres mode and `InMemoryRequirementRepository` in memory mode alongside `objectStore`.
   - `GET /api/v1/delivery-spec` and `GET /api/spec` (`viewer`+): returns machine-readable package spec and 20MB limit.
   - `POST /api/v1/packages/validate` (`maintainer`+): dry-run validation via `validateDeliveryPackage`.
   - `POST /api/v1/packages/upload` (`maintainer`+): validates package, stores files in `objectStore`, persists immutable snapshot via `requirementRepository.publishSnapshot` (`200` `replayed: true` on idempotent replay, `409` on `requestId` digest conflict or stale `baseSnapshotId`).
   - `GET /api/v1/requirements` (`viewer`+): list/search requirements (`?productId=...&status=...&reviewStatus=confirmed|pending&archived=false&q=...`).
   - `GET /api/v1/requirements/:slug` (`viewer`+): detail + snapshots + confirmations.
   - `POST /api/v1/requirements/:slug/snapshots/:snapshotId/confirm` (`reviewer`+): records append-only confirmation bound to exact `(snapshotId, snapshotSha)`.
   - `POST /api/v1/requirements/:slug/snapshots/:snapshotId/context-token` (`viewer`+): mints <=15m HMAC capability token.
   - `GET /api/v1/requirements/:slug/snapshots/:snapshotId/context` (`viewer`+ OR valid `?token=...` context token; returns `401` if unauthenticated, `Cache-Control: private, no-store`).
   - `GET/POST /api/v1/requirements/:slug/comments`, `PATCH/DELETE /api/v1/requirements/:slug/comments/:commentId`.
   - `GET/POST /api/v1/requirements/:slug/defects`, `PATCH /api/v1/requirements/:slug/defects/:defectId`, `POST .../defects/:defectId/attachments` (magic-byte check, 8MB/file, 8-attachment cap, never expose raw `objectUri`), and `GET .../defects/:defectId/attachments/:attachmentId` (auth-proxied download).
2. **Tests (`apps/control-plane/src/requirement-routes.test.ts`)**:
   - Test upload/idempotency/CAS, confirmation reset, section comments & single-level reply guard, defects & 8-attachment cap + proxied download, context token vs 401 anonymous rejection, cross-org isolation, and RBAC.

## Acceptance Criteria
1. All `/api/v1/requirements/*`, `/api/v1/packages/*`, and `/api/v1/delivery-spec` routes work end-to-end with zero anonymous access.
2. Control-plane build, typecheck, and test suite pass cleanly.
