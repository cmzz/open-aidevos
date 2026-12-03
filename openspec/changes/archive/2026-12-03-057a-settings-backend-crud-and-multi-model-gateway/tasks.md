# Tasks: 057a-settings-backend-crud-and-multi-model-gateway

## Implementation Tasks
- [ ] Create `apps/control-plane/src/settings-routes.ts` implementing org-scoped `GET/PUT /api/v1/settings`, project `PATCH/DELETE/test-connection/refs`, `tracker_connections` CRUD + test (`secret_ref` only), `PUT /api/v1/capacity/policy`, auditable `DELETE /api/v1/capacity/locks/:lockKey`, and `POST/PATCH /api/v1/templates` in both Postgres and in-memory modes.
- [ ] Update `apps/control-plane/src/app.ts` to register `settings-routes.ts`, validate `forgeSecretRef` with `/^(env|vault|kms):\/\/[^\s]+$/`, make `GET /api/v1/auth/status` detect active session/PAT non-fatally, gate capacity policy/lock mutations to `org_admin`, and add `/inbox`, `/runs`, `/settings`, `/settings/*`, `/login`, and `/setup` to the SPA fallback routes.
- [ ] Create `apps/control-plane/src/settings-routes.test.ts` testing every new settings/project/tracker/capacity/template endpoint, zero-secret rejection, RBAC enforcement, `forgeSecretRef` validation, and `/api/v1/auth/status` session recognition.

## Verification
- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/control-plane test`
