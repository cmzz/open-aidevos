# Tasks: 057a-settings-backend-crud-and-multi-model-gateway

## Implementation Tasks
- [ ] Upgrade `deploy/compose/demo-gateway.mjs` to support `LLM_GATEWAY_ROUTES_JSON` route-table multi-upstream routing (`/routes/<routeId>/v1/*`) with upstream-only credential injection, optional per-route model override, non-secret route summary on `/healthz`, and an importable server factory while preserving `/v1/*` compatibility.
- [ ] Create `apps/control-plane/src/settings-routes.ts` implementing org-scoped `GET/PUT /api/v1/settings`, project `PATCH/DELETE/test-connection/refs`, `tracker_connections` CRUD + test (`secret_ref` only), `PUT /api/v1/capacity/policy`, auditable `DELETE /api/v1/capacity/locks/:lockKey`, and `POST/PATCH /api/v1/templates` in both Postgres and in-memory modes.
- [ ] Update `apps/control-plane/src/app.ts` to register `settings-routes.ts`, gate capacity policy/lock mutations to `org_admin`, and add `/inbox`, `/runs`, `/settings`, `/settings/*`, `/login`, and `/setup` to the SPA fallback routes.
- [ ] Create `apps/control-plane/src/settings-routes.test.ts` testing every new settings/project/tracker/capacity/template endpoint, zero-secret rejection, RBAC enforcement, and live multi-upstream routing in `demo-gateway.mjs`.

## Verification
- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/control-plane test`
