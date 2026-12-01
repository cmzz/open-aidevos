# Tasks

- [ ] Add `GET /api/v1/runs/:id/evidence` (with server-side unified diff parser) and static SPA serving of `apps/web/dist` in `apps/control-plane`.
- [ ] Wire `apps/web/src/` screens (`Spec Intake`, `Batch Dispatch`, `Fleet Tower`, `PR Evidence Cockpit`) to live API endpoints with 3-second polling and 1-click Sync / Dispatch / Approve / Reject / Retry actions.
- [ ] Complete `deploy/compose/bootstrap.mjs` to auto-seed Postgres, create the real Gitea fixture repo with `openspec/changes/first-change/`, and seed the 5 built-in workflow templates.
- [ ] Add an automated E2E smoke script (`scripts/e2e-compose-smoke.mjs`) proving `docker compose up` -> Sync repo OpenSpec -> Run -> Offline Verify -> Approve -> Real Gitea PR with matching `head_sha` completes in under 10 minutes with 0 leaked containers.
- [ ] Verify with `pnpm build && pnpm typecheck && pnpm test`.
