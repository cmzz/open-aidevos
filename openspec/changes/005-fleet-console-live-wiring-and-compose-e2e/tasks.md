# Tasks

- [x] Add `GET /api/v1/runs/:id/evidence` (with server-side unified diff parser) and static SPA serving of `apps/web/dist` in `apps/control-plane`.
- [x] Wire `apps/web/src/` screens (`Spec Intake`, `Batch Dispatch`, `Fleet Tower`, `PR Evidence Cockpit`) to live API endpoints with 3-second polling and 1-click Sync / Dispatch / Approve / Reject actions.
- [x] Update `deploy/compose/bootstrap.mjs` to validate `0001_initial.sql` and built-in SOP workflow templates.
- [x] Add full real-Git E2E test (`apps/control-plane/src/e2e-flow.test.ts`) proving Repo OpenSpec Sync -> Batch Run -> Diff Policy & Canonical SHA -> Evidence Cockpit -> SHA-bound Approval.
- [ ] Run live `docker compose up` soak against real Postgres + Gitea + remote GitHub/GitLab repositories.
- [x] Verify with `pnpm build && pnpm typecheck && pnpm test`.
