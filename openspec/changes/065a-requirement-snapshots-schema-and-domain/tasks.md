# Tasks: 065a-requirement-snapshots-schema-and-domain

## Implementation Tasks
- [ ] Create `packages/db/migrations/0007_requirement_delivery.sql` adding `requirements`, append-only `requirement_snapshots` and `requirement_confirmations`, `requirement_defects`, and `CHECK`-guarded `requirement_comments` with `FORCE ROW LEVEL SECURITY` and `aidevos_app` grants.
- [ ] Add Zod schemas and TypeScript types for requirements, snapshots, confirmations, defects, attachments, and comments in `packages/contracts/src/index.ts`.
- [ ] Implement `RequirementRepository`, `PgRequirementRepository`, and `InMemoryRequirementRepository` in `packages/db/src/requirement-repo.ts` (exported from `packages/db/src/index.ts`) enforcing `requestId`+`snapshotSha` idempotency, `baseSnapshotId` CAS, confirmation reset on new snapshot, single-level replies, and 8-attachment transactional cap.
- [ ] Add comprehensive unit and RLS/transaction tests in `packages/db/src/requirement-repo.test.ts`.
- [ ] Update `packages/db/src/schema.test.ts` to include `0007_requirement_delivery.sql` and verify 29 domain tables, `FORCE RLS`, and append-only triggers.

## Verification
- `pnpm --filter @aidevos-open/db... build`
- `pnpm --filter @aidevos-open/contracts --filter @aidevos-open/db typecheck`
- `pnpm --filter @aidevos-open/db test`
