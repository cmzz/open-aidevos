# Proposal: 065b-requirement-packages-api-and-context

## Summary
Expose the full Product Delivery & Requirements Management HTTP API in `apps/control-plane` on top of `065a` (`RequirementRepository`) and existing `@aidevos-open/evidence` `ObjectStore`, delivering lenient Agent/Skill package validation & upload, immutable snapshot persistence, section-anchored comments, revision-bound confirmations, defects with auth-proxied attachments, and prompt-injection-safe Agent context export — with zero company hardcoding and zero anonymous routes.

## Target Paths
- `apps/control-plane/src/product-delivery-lint.ts`
- `apps/control-plane/src/requirement-routes.ts`
- `apps/control-plane/src/app.ts`
- `apps/control-plane/src/requirement-routes.test.ts`

## Design & Requirements
1. **Lenient Package Lint, Section Diff & Context Builder (`apps/control-plane/src/product-delivery-lint.ts`)**:
   - Validate package manifests with safe relative file paths (no traversal, no `manifest.json` collision), 20MB total byte limit, required `entryPrdPath` existence, and optional configurable `ProductVersionPolicy` (`pattern`, `allowedBumps`, `requiredPrdSections`).
   - Distinguish Hard Errors (reject 400), Auto-Fixes (normalize version prefix `1.6 -> v1.6`), and Warnings (non-blocking, persisted on snapshot).
   - Parse Markdown headings (`#`–`####`) into section anchors and compute `changedSections` between two PRD revisions.
   - Build `buildRequirementReviewContext(...)` exporting PRD, AI Context, demo list, and review summary highlighting `【采纳】`/`【已采纳】` decisions, prefixed with an explicit anti-prompt-injection data-boundary notice.
   - Provide short-TTL (<= 15 min) HMAC-SHA256 capability token mint/verify helpers bound to `(orgId, snapshotId, snapshotSha, aud: 'requirement-context')`.
2. **Control Plane Routes (`apps/control-plane/src/requirement-routes.ts` registered in `apps/control-plane/src/app.ts`)**:
   - Wire `PgRequirementRepository` in Postgres mode and `InMemoryRequirementRepository` in memory mode alongside `objectStore`.
   - `GET /api/v1/delivery-spec` (and alias `GET /api/spec` for Skill compatibility, `viewer`+): returns machine-readable package spec and limits (`maxPackageBytes: 20971520`).
   - `POST /api/v1/packages/validate` (`maintainer`+): dry-run validation returning `{ ok, errors, fixes, warnings, changedSections }`.
   - `POST /api/v1/packages/upload` (`maintainer`+): validates package, stores files in `objectStore` with SHA-256 digests, persists immutable snapshot via `requirementRepository.publishSnapshot` (returns `200` with `replayed: true` on idempotent replay, `409` on `requestId` digest conflict or stale `baseSnapshotId`).
   - `GET /api/v1/requirements` (`viewer`+): list/search requirements (`?productId=...&status=...&reviewStatus=confirmed|pending&archived=false&q=...`).
   - `GET /api/v1/requirements/:slug` (`viewer`+): requirement detail with snapshots and confirmations.
   - `POST /api/v1/requirements/:slug/snapshots/:snapshotId/confirm` (`reviewer`+): records append-only confirmation bound to exact `(snapshotId, snapshotSha)`.
   - `POST /api/v1/requirements/:slug/snapshots/:snapshotId/context-token` (`viewer`+): mints short-TTL (<= 15m) signed read-only context token.
   - `GET /api/v1/requirements/:slug/snapshots/:snapshotId/context` (`viewer`+ OR valid `?token=...` context capability token; rejects unauthenticated requests with `401` and sets `Cache-Control: private, no-store`).
   - `GET/POST /api/v1/requirements/:slug/comments`, `PATCH /api/v1/requirements/:slug/comments/:commentId` (resolve/edit), `DELETE /api/v1/requirements/:slug/comments/:commentId`.
   - `GET/POST /api/v1/requirements/:slug/defects`, `PATCH /api/v1/requirements/:slug/defects/:defectId`, `POST /api/v1/requirements/:slug/defects/:defectId/attachments` (stores in `objectStore`, validates PNG/JPEG/WebP/GIF magic bytes, enforces 8MB/file and 8-attachment cap, never exposes raw `objectUri` in responses), and `GET /api/v1/requirements/:slug/defects/:defectId/attachments/:attachmentId` (auth-proxied download).
3. **Tests (`apps/control-plane/src/requirement-routes.test.ts`)**:
   - Test validate/upload/idempotent replay/409 conflict/stale CAS, confirmation reset on new snapshot, section comments & single-level reply enforcement, defect creation + 8-attachment cap + auth-proxied download, context export with anti-injection header + 15m token vs unauthenticated 401, and cross-org isolation / RBAC.

## Acceptance Criteria
1. All product delivery & requirement routes work end-to-end with `ObjectStore` and `RequirementRepository`, enforcing RBAC and zero anonymous access.
2. Control-plane build, typecheck, and test verification commands pass cleanly.
