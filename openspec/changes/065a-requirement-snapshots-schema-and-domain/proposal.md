# Proposal: 065a-requirement-snapshots-schema-and-domain

## Summary
Add the PostgreSQL 16 schema (`0007_requirement_delivery.sql`), Zod contracts, and transactional repository layer for absorbing `qlj-product-delivery`'s immutable Product Requirements, Version Snapshots, Confirmations, Section Reviews, and Defects into `aidevos-open` — strictly honoring `FORCE ROW LEVEL SECURITY`, append-only immutability, and zero commercialization.

## Target Paths
- `packages/db/migrations/0007_requirement_delivery.sql`
- `packages/contracts/src/index.ts`
- `packages/db/src/requirement-repo.ts`
- `packages/db/src/index.ts`
- `packages/db/src/requirement-repo.test.ts`
- `packages/db/src/schema.test.ts`

## Design & Requirements
1. **PostgreSQL 16 Migration (`packages/db/migrations/0007_requirement_delivery.sql`)**:
   - Extends schema from 24 to 29 domain tables (all with composite `(org_id, id)` PKs, `ENABLE ROW LEVEL SECURITY`, `FORCE ROW LEVEL SECURITY`, and guarded `aidevos_app` grants):
     - `requirements` (belongs to `products(org_id, id)`, unique `(org_id, slug)`, `status IN ('draft','in_review','confirmed','in_delivery','delivered','archived')`, `latest_version_label`, `latest_snapshot_id`, `confirmed_snapshot_id`, `archived`, `notes`, `module`, `business_tags jsonb`).
     - `requirement_snapshots` (append-only trigger `prevent_append_only_mutation()`, `UNIQUE (org_id, requirement_id, request_id)`, `version_label`, `base_snapshot_id`, `snapshot_sha sha256_hex`, `manifest_uri`, `ai_context_uri`, `entry_prd_path`, `entry_demo_path`, `files_manifest jsonb`, `change_summary`, `change_reason`, `source IN ('cli','web','api','import')`, `warnings jsonb`, `changed_sections jsonb`, `submitted_by_user_id`).
     - `requirement_confirmations` (append-only trigger `prevent_append_only_mutation()`, `UNIQUE (org_id, snapshot_id, actor_user_id)`, bound to exact `(snapshot_id, snapshot_sha)`).
     - `requirement_defects` (`priority IN ('P0','P1','P2','P3')`, `status IN ('open','in_progress','resolved','closed')`, `attachments jsonb` storing `{id, objectUri, sha256, filename, contentType, sizeBytes}`, optional `linked_issue_intake_id` referencing `issue_intakes(org_id, id)`).
     - `requirement_comments` (strictly separate from `0005_review_comments.sql`; supports `target_kind IN ('snapshot_section','defect')`, optional `parent_id`, `document_path`, `section_anchor`, `section_title`, `quote` <= 2000 chars, `body`, `attachments jsonb`, `resolved`, `resolved_by_user_id`, `resolved_at`, `author_user_id`, `edited_at`).
     - **Strict CHECK constraints on `requirement_comments`**:
       1. Mutually exclusive targets: `(target_kind = 'snapshot_section' AND snapshot_id IS NOT NULL AND defect_id IS NULL) OR (target_kind = 'defect' AND defect_id IS NOT NULL AND snapshot_id IS NULL)`.
       2. Replies only on section comments: `parent_id IS NULL OR target_kind = 'snapshot_section'`.
       3. Replies cannot carry `quote` or `resolved=true`: `parent_id IS NULL OR (quote = '' AND resolved = false)`.
2. **Contracts (`packages/contracts/src/index.ts`)**:
   - Add Zod schemas and TypeScript types for `Requirement`, `RequirementSnapshot`, `RequirementSnapshotFile`, `RequirementConfirmation`, `RequirementDefect`, `RequirementAttachment`, `RequirementComment`, and their create/update input schemas.
3. **Repository (`packages/db/src/requirement-repo.ts`)**:
   - Implement `RequirementRepository`, `PgRequirementRepository` (all queries inside `withOrgTransaction`), and `InMemoryRequirementRepository`.
   - Enforce `requestId` + `snapshotSha` idempotency (same `requestId` + same `snapshotSha` replays existing snapshot; same `requestId` + different `snapshotSha` throws conflict error).
   - Enforce CAS concurrency via `baseSnapshotId` (must match `requirements.latest_snapshot_id` when updating an existing requirement; publishing a new snapshot clears `confirmed_snapshot_id` to null so confirmation is never inherited).
   - Enforce single-level reply constraint (parent comment must itself have `parentId === null`) and transactional 8-attachment cap on `requirement_defects` (`SELECT ... FOR UPDATE` check `jsonb_array_length < 8`).
4. **Schema Invariant Test (`packages/db/src/schema.test.ts`)**:
   - Update migration list to `0001`..`0007` and verify 29 domain tables, zero billing tables, `FORCE RLS`, and append-only triggers on `requirement_snapshots` and `requirement_confirmations`.

## Acceptance Criteria
1. Migration `0007_requirement_delivery.sql`, contracts, `PgRequirementRepository`, `InMemoryRequirementRepository`, and tests pass all verification commands cleanly.
2. Zero regressions on existing 24-table tests and single-repo workflows.
