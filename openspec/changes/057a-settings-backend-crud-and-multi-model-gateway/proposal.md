# Proposal: 057a-settings-backend-crud-and-multi-model-gateway

## Summary
Add full actionable Control Plane backend CRUD APIs for the Unified System Settings Hub (`org_settings`, AI model routing presets, Projects & Git Forges edit/delete/test-connection/refs, Jira/Linear `tracker_connections`, editable `quota_policies` & auditable lock release, Workflow Template create/toggle, plus SPA fallback routes for `/inbox`, `/runs`, `/settings/*`, `/login`, `/setup`) and upgrade `deploy/compose/demo-gateway.mjs` into a route-table multi-upstream LLM gateway (`/routes/<routeId>/v1/*`) while strictly upholding zero-secret and zero-commercialization invariants.

## Target Paths
- `deploy/compose/demo-gateway.mjs`
- `apps/control-plane/src/settings-routes.ts`
- `apps/control-plane/src/app.ts`
- `apps/control-plane/src/settings-routes.test.ts`

## Security & Architecture Guardrails (Mandatory)
1. **Zero Commercialization**: `PUT /api/v1/capacity/policy` manages engineering concurrency guardrails only (`maxConcurrentRuns`, `maxConcurrentTasks`, `maxReworkLoops`, `sandboxTimeoutSec`, `dailyTokenBudget`). Zero billing, pricing, or commercial fields.
2. **Zero-Secret Boundary**: `org_settings`, `routingPresets`, `projects`, and `tracker_connections` MUST NEVER accept or persist raw API keys/secrets. `tracker_connections.secretRef` MUST match `^(env|vault|kms)://[^\\s]+$`. Upstream LLM API keys exist ONLY inside `demo-gateway.mjs` environment configuration, never in the database or task sandboxes.
3. **Forge-Agnostic Core**: Connection tests and branch ref lookups use `GitForgeAdapter` or safe local git checks without embedding provider-specific REST protocol details inside `apps/control-plane`.
4. **Org Isolation & RBAC**: Every Postgres operation runs inside `withOrgTransaction(pool, orgId, ...)` enforcing `FORCE RLS`, and all mutating routes obey Control Plane RBAC (`org_admin` for admin/policy/lock mutations, `operator` for settings/project/tracker updates).

## Design & Requirements
1. **`deploy/compose/demo-gateway.mjs`**:
   - Support an optional JSON route table via `LLM_GATEWAY_ROUTES_JSON` (e.g., mapping `routeId` -> `{ protocol: 'openai' | 'anthropic', upstreamUrl, apiKeyEnv?, allowKeyless?, modelOverride? }`), resolving any upstream key strictly from `process.env[route.apiKeyEnv]` inside the gateway process.
   - Route `/routes/<routeId>/v1/*` to the matching upstream (stripping `/routes/<routeId>` before joining `/v1/*`, stripping client `authorization`/`x-api-key`, injecting upstream auth header, and applying optional `modelOverride`). Return `404 { error: 'unknown_gateway_route' }` for unknown route IDs.
   - Keep existing `/v1/*` OpenAI/Anthropic proxy and offline deterministic fallback 100% backward compatible.
   - Include non-secret configured route IDs and protocols (never keys!) in `GET /healthz`.
   - Export a clean `createGatewayServer(config)` helper (or guard `server.listen` when imported in tests) so Vitest can test multi-upstream routing cleanly without spawning orphaned sockets.
2. **`apps/control-plane/src/settings-routes.ts`**:
   - Export `registerSettingsRoutes(app, deps)` supporting both PostgreSQL (`pool` with `withOrgTransaction`) and in-memory fallback (for unit tests without PG):
     - `GET /api/v1/settings` and `PUT /api/v1/settings`: read/update `org_settings.settings` JSONB (`defaultLocale`, `defaultBackend`, `defaultModel`, `defaultReviewerModel`, `routingPresets`). Each routing preset supports `{ id, name, backend, model, reviewerBackend?, reviewerModel?, wireApi?, gatewayRoute? }`. Reject payloads containing suspicious secret keys (`apiKey`, `secretKey`, `accessToken`, `sk-...`) fail-closed with `400`.
     - `PATCH /api/v1/projects/:id`, `DELETE /api/v1/projects/:id`: org-scoped project metadata update (branch, instance, repoId, secretRef, localRepoPath) and deletion.
     - `POST /api/v1/projects/:id/test-connection`: checks project reachability (local git repo check when `localRepoPath` exists, or `GitForgeAdapter` check) and returns `{ ok, latencyMs, defaultBranch, headSha?, message }`.
     - `GET /api/v1/projects/:id/refs`: returns `{ projectId, defaultBranch, headSha, refs }` (reading local git refs when `localRepoPath` exists, or returning default branch metadata) so the UI can pre-fill rebase target SHAs.
     - `GET /api/v1/settings/trackers`, `POST /api/v1/settings/trackers`, `PATCH /api/v1/settings/trackers/:id`, `DELETE /api/v1/settings/trackers/:id`, `POST /api/v1/settings/trackers/:id/test`: full CRUD + connection check on `tracker_connections` (`jira`, `linear`, `github`, `gitlab`, `gitea`), strictly validating `secretRef` matches `^(env|vault|kms)://[^\\s]+$`.
     - `PUT /api/v1/capacity/policy`: updates org `quota_policies` (engineering concurrency limits with positive integer validation) and returns the updated policy.
     - `DELETE /api/v1/capacity/locks/:lockKey`: releases a stuck resource lock for the org and appends an `audit_events` record (`resource_lock_released`).
     - `POST /api/v1/templates` and `PATCH /api/v1/templates/:id`: validate a declarative SOP workflow definition via existing contract validation and register/toggle template availability.
3. **`apps/control-plane/src/app.ts`**:
   - Wire `registerSettingsRoutes(...)` into `buildControlPlaneApp`.
   - Extend the SPA fallback routes array to include `/inbox`, `/runs`, `/settings`, `/settings/*`, `/login`, and `/setup` alongside existing routes (`/fleet`, `/reviews`, `/specs`, `/issues`, `/templates`, `/capacity`, `/runs/*`).
   - Enforce RBAC in `onRequest` so `PUT /api/v1/capacity/policy` and `DELETE /api/v1/capacity/locks/*` require `org_admin` in non-dev auth modes.
4. **`apps/control-plane/src/settings-routes.test.ts`**:
   - Test `GET/PUT /api/v1/settings` + routing presets + secret rejection (`400`).
   - Test project `PATCH`, `DELETE`, `test-connection`, and `refs`.
   - Test `tracker_connections` CRUD + fail-closed rejection of raw secrets (must use `env://` / `vault://` / `kms://`).
   - Test `PUT /api/v1/capacity/policy` (valid bounds + invalid bounds `400` + `org_admin` RBAC in `local` mode) and `DELETE /api/v1/capacity/locks/:lockKey` audit trail.
   - Test `POST /api/v1/templates` and `PATCH /api/v1/templates/:id`.
   - Test `demo-gateway.mjs` multi-upstream `/routes/<routeId>/v1/*` forwarding, header stripping, upstream auth injection, model override, `404 unknown_gateway_route`, and `JSON.stringify(healthBody)` secret-redaction check against ephemeral local mock HTTP servers; also verify the standalone entrypoint (`node deploy/compose/demo-gateway.mjs`) starts cleanly using only `process.env` (never referencing undefined properties such as `process.legacyEnv`).
- Verify `POST /api/v1/projects` accepts valid `forgeSecretRef` values containing the letter `s` (e.g. `vault://projects/settings` via single-backslash regex `/^(env|vault|kms):\/\/[^\s]+$/`) and rejects raw secrets.

## Acceptance Criteria
1. `demo-gateway.mjs` supports named multi-upstream `/routes/<routeId>/v1/*` routing with upstream-only credential injection and exposes non-secret route metadata on `/healthz` while preserving `/v1/*` backward compatibility.
2. All Settings Hub backend CRUD endpoints (`settings`, `projects`, `trackers`, `capacity/policy`, `capacity/locks`, `templates`) work cleanly in both PostgreSQL (`withOrgTransaction`) and in-memory modes, enforcing zero-secret and RBAC invariants.
3. SPA fallback in `apps/control-plane/src/app.ts` covers `/inbox`, `/runs`, `/settings`, `/settings/*`, `/login`, and `/setup`.
4. `pnpm build`, `pnpm typecheck`, and `pnpm --filter @aidevos-open/control-plane test` pass cleanly.
