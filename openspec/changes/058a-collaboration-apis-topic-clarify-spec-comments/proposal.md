# Proposal: 058a-collaboration-apis-topic-clarify-spec-comments

## Summary
Add the full backend Human-AI Collaboration APIs so engineers can collaborate end-to-end inside the Web Console without leaving the UI: direct Topic/Issue creation (`POST /api/v1/projects/:id/issue-intakes`), inline Clarification Q&A resume (`POST /api/v1/projects/:id/issue-intakes/:intakeId/clarify`), Draft Spec revision requests (`POST /api/v1/projects/:id/issue-intakes/:intakeId/revise-spec`), safe OpenSpec Markdown file reader (`GET /api/v1/projects/:id/specs/:specId/files`), line-anchored inline diff review comments (`GET/POST /api/v1/runs/:id/comments`), and human-guided rework (`POST /api/v1/runs/:id/request-changes` feeding comments into `g+1` `previousFailureFeedback`). Also add Postgres migration `0005_review_comments.sql` with `FORCE RLS` and idempotent `aidevos_app` table/default-privilege grants so upgrades from v0.1.0 never hit `42501 permission denied`.

## Target Paths
- `packages/db/migrations/0005_review_comments.sql`
- `packages/db/src/schema.test.ts`
- `scripts/verify-live-infra.mjs`
- `apps/control-plane/src/collaboration-routes.ts`
- `apps/control-plane/src/app.ts`
- `apps/control-plane/src/collaboration-routes.test.ts`

## Security & Architecture Guardrails (Mandatory)
1. **Fail-Closed Verification & Generation Binding**: `POST /api/v1/runs/:id/request-changes` MUST verify `expectedGeneration`, `expectedHeadSha`, and (when present) `expectedDiffSha` before advancing generation, returning `412` on any mismatch.
2. **Org Isolation (`FORCE RLS`) & Upgrade Grants**: `review_comments` MUST enable and force row-level security (`org_id = current_setting('app.org_id', true)::uuid`). Every PG query runs inside `withOrgTransaction(pool, orgId, ...)`. Migration `0005_review_comments.sql` MUST include an idempotent `DO $$` block granting `SELECT, INSERT, UPDATE, DELETE` on all tables in `public`, `EXECUTE` on all functions in `public`, and `ALTER DEFAULT PRIVILEGES` to `aidevos_app` when role `aidevos_app` exists.
3. **Path Traversal Protection**: `GET /api/v1/projects/:id/specs/:specId/files` MUST strictly read only files from the frozen spec's `bundleUri` JSON artifact or safe relative markdown files inside `<localRepoPath>/openspec/changes/<changeKey>` (or matching archive directory), rejecting any `..` or symlink escape outside the spec directory.
4. **Zero Commercialization & Zero Secrets**: Zero billing fields; reject suspicious raw secret keys on mutating collaboration payloads.

## Design & Requirements
1. **`packages/db/migrations/0005_review_comments.sql`**:
   - Create `review_comments` table:
     - `org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE`
     - `id uuid NOT NULL DEFAULT gen_random_uuid()`
     - `run_id uuid NOT NULL`
     - `generation integer NOT NULL CHECK (generation >= 1)`
     - `file_path text NOT NULL`
     - `line_number integer NOT NULL CHECK (line_number >= 1)`
     - `body text NOT NULL`
     - `author_subject text NOT NULL`
     - `created_at timestamptz NOT NULL DEFAULT now()`
     - `PRIMARY KEY (org_id, id)`
     - Index on `(org_id, run_id, generation, created_at)`
   - Enable and force RLS on `review_comments` with org-scoped policy `review_comments_org_isolation`.
   - Include idempotent `DO $$` block granting `SELECT, INSERT, UPDATE, DELETE` on all tables, `USAGE, SELECT` on all sequences, `EXECUTE` on all functions in `public`, and `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO aidevos_app` when `aidevos_app` exists.
2. **`packages/db/src/schema.test.ts` & `scripts/verify-live-infra.mjs`**:
   - Update migration list assertions to include `0005_review_comments.sql` (5 total migrations) and verify `review_comments` has `FORCE ROW LEVEL SECURITY`.
3. **`apps/control-plane/src/collaboration-routes.ts`**:
   - Export `registerCollaborationRoutes(app, deps)` supporting both PostgreSQL (`withOrgTransaction`) and in-memory fallback:
     - `POST /api/v1/projects/:id/issue-intakes`: Accepts `{ title, body?, profile?: 'bugfix' | 'feature', autoImplRequested?: boolean, sourceKind?: 'github' | 'gitlab' | 'gitea' | 'jira' | 'linear' }`. Validates non-empty `title`, derives next local issue number (`local-<N>` or numeric string), reserves a valid changeKey via `reserveIssueChangeKey`, upserts into `issueIntakeRepository` (recording `body`, `createdFromConsole: true`, and `createdBy: actor` in `metadata`), appends audit event `issue_intake_created`, and returns `201 { intake }`.
     - `POST /api/v1/projects/:id/issue-intakes/:intakeId/clarify`: Accepts `{ answers?: Array<{ question?: string; answer: string }>, body?: string }`. Validates intake exists in org & project and has non-empty clarification content. Appends structured clarification entry (`submittedBy`, `submittedAt`, `answers`, `body`) to `metadata.clarifications`, transitions phase `awaiting_clarification` -> `spec_authoring` (or preserves phase if already authoring), decrements `clarificationsLeft` (min 0), appends audit event `issue_clarification_submitted`, and returns `200 { intake }`.
     - `POST /api/v1/projects/:id/issue-intakes/:intakeId/revise-spec`: Accepts `{ feedback: string }`. Validates non-empty feedback, appends to `metadata.revisionFeedback`, transitions `spec_pr_open` -> `superseding` (or updates metadata cleanly), appends audit event `spec_revision_requested`, and returns `200 { intake }`.
     - `GET /api/v1/projects/:id/specs/:specId/files`: Looks up spec revision in org/project (`404` if missing). Loads markdown files from frozen `bundleUri` (when `file://` JSON object exists with `files`) or safely scans `<localRepoPath>/openspec/changes/<changeKey>` (and archive fallback `openspec/changes/archive/*-<changeKey>`), returning `{ specId, changeKey, revision, files: Array<{ path: string; content: string }> }`.
     - `GET /api/v1/runs/:id/comments`: Optional `?generation=N` query filter. Returns `{ runId, comments }` sorted chronologically.
     - `POST /api/v1/runs/:id/comments`: Accepts `{ generation?, filePath, lineNumber, body }`. Validates run exists in org, `filePath` is non-empty safe relative path, `lineNumber` is positive integer, `body` is non-empty (max 4000 chars). Persists comment with `authorSubject: resolveActor(request)` and returns `201 { comment }`.
     - `POST /api/v1/runs/:id/request-changes`: Accepts `{ expectedGeneration, expectedHeadSha, expectedDiffSha?, summary, comments?: Array<{ filePath, lineNumber, body }> }`. Enforces `approver` role in `oidc` mode, verifies run exists & `expectedGeneration` / `expectedHeadSha` / `expectedDiffSha` match (`412` on mismatch), validates non-empty `summary`, stores any provided inline comments into `review_comments`, records durable evidence (`kind: 'verification'`, `slot: 'human-review-g<N>'`, `payload: { approved: false, exitCode: 1, summary, comments, requestedBy: actor }`), advances run to `g+1` via `orchestrator.rebaseRun(orgId, runId, detail.run.baseSha)` (carrying human feedback for the next agent execution), appends audit event `human_changes_requested`, and returns `200 { ok: true, run, commentsAdded }`.
4. **`apps/control-plane/src/app.ts`**:
   - Register `registerCollaborationRoutes(...)` inside `buildControlPlaneApp`.
   - Ensure `POST /api/v1/runs/:id/request-changes` is treated as an approval/review-decision route for RBAC (`approver` role in non-dev auth modes).
   - Ensure `POST /api/v1/worker/claim` includes prior generation `human-review-g*` evidence summaries & inline diff comments inside `previousFailureFeedback` so the next `g+1` coding agent automatically receives every human review comment!
5. **`apps/control-plane/src/collaboration-routes.test.ts`**:
   - Test all 6 endpoints end-to-end in memory mode (topic creation, clarification Q&A transition, spec revision feedback, spec markdown file reader including `..` traversal rejection, inline diff comments GET/POST, request-changes `412` SHA/generation fencing + `g+1` generation advance + `previousFailureFeedback` delivery on `/api/v1/worker/claim`).
   - Test PG `withOrgTransaction` (`set_config('app.org_id', ...)`) path for `review_comments`.

## Acceptance Criteria
1. Migration `0005_review_comments.sql` creates `review_comments` with `FORCE RLS` and grants `aidevos_app` table/default privileges cleanly; `packages/db/src/schema.test.ts` and `scripts/verify-live-infra.mjs` reflect all 5 migrations.
2. All 6 collaboration APIs work in both PG and in-memory modes, enforcing fail-closed SHA/generation checks, RBAC, and path safety.
3. Human inline diff comments + summary submitted via `request-changes` are delivered into `previousFailureFeedback` when the worker claims the `g+1` implement task.
4. Verification commands pass cleanly.
