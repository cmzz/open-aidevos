# Tasks: 058a-collaboration-apis-topic-clarify-spec-comments

## Implementation Tasks
- [ ] Create `packages/db/migrations/0005_review_comments.sql` with `review_comments` table, `FORCE RLS`, and idempotent `aidevos_app` table/function/default-privilege grants.
- [ ] Update `packages/db/src/schema.test.ts` and `scripts/verify-live-infra.mjs` to cover all 5 migrations including `0005_review_comments.sql` and `FORCE RLS` on `review_comments`.
- [ ] Create `apps/control-plane/src/collaboration-routes.ts` implementing `POST /api/v1/projects/:id/issue-intakes`, `POST /api/v1/projects/:id/issue-intakes/:intakeId/clarify`, `POST /api/v1/projects/:id/issue-intakes/:intakeId/revise-spec`, `GET /api/v1/projects/:id/specs/:specId/files`, `GET/POST /api/v1/runs/:id/comments`, and `POST /api/v1/runs/:id/request-changes` in both Postgres (`withOrgTransaction`) and in-memory modes.
- [ ] Update `apps/control-plane/src/app.ts` to wire `registerCollaborationRoutes`, gate `request-changes` to `approver` RBAC, and inject human review comments/summaries into `previousFailureFeedback` on `/api/v1/worker/claim`.
- [ ] Create `apps/control-plane/src/collaboration-routes.test.ts` verifying every collaboration endpoint, fail-closed `412` fencing, `previousFailureFeedback` injection on `g+1`, path traversal rejection, and PG `withOrgTransaction` execution.

## Verification
- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/db test`
- `pnpm --filter @aidevos-open/control-plane test`
