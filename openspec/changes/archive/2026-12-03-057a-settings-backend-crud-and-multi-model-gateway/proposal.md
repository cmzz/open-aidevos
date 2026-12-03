# Proposal: 057a-settings-backend-crud-and-multi-model-gateway

## Summary
Add full actionable Control Plane backend CRUD APIs for the Unified System Settings Hub (`org_settings`, AI model routing presets, Projects & Git Forges edit/delete/test-connection/refs, Jira/Linear `tracker_connections`, editable `quota_policies` & auditable lock release, Workflow Template create/toggle), refine `/api/v1/auth/status` to optionally detect an active session/PAT non-fatally, and extend SPA fallback routes for `/inbox`, `/runs`, `/settings/*`, `/login`, and `/setup`.

## Target Paths
- `apps/control-plane/src/settings-routes.ts`
- `apps/control-plane/src/app.ts`
- `apps/control-plane/src/settings-routes.test.ts`

## Security & Architecture Guardrails (Mandatory)
1. **Zero Commercialization**: `PUT /api/v1/capacity/policy` manages engineering concurrency guardrails only (`maxConcurrentRuns`, `maxConcurrentTasks`, `maxReworkLoops`, `sandboxTimeoutSec`, `dailyTokenBudget`). Zero billing, pricing, or commercial fields.
2. **Zero-Secret Boundary**: `org_settings`, `routingPresets`, `projects`, and `tracker_connections` MUST NEVER accept or persist raw API keys/secrets. `tracker_connections.secretRef` and `projects.forgeSecretRef` MUST match the single-backslash regex `/^(env|vault|kms):\/\/[^\s]+$/` (allowing valid lowercase letters such as `s` in `vault://projects/settings`).
3. **Forge-Agnostic Core**: Connection tests and branch ref lookups use `GitForgeAdapter` or safe local git checks without embedding provider-specific REST protocol details inside `apps/control-plane`.
4. **Org Isolation & RBAC**: Every Postgres operation runs inside `withOrgTransaction(pool, orgId, ...)` enforcing `FORCE RLS`, and all mutating routes obey Control Plane RBAC (`org_admin` for admin/policy/lock mutations, `operator` for settings/project/tracker updates).

## Design & Requirements
1. **`apps/control-plane/src/settings-routes.ts`**:
   - Export `registerSettingsRoutes(app, deps)` supporting both PostgreSQL (`pool` with `withOrgTransaction`) and in-memory fallback (for unit tests without PG):
     - `GET /api/v1/settings` and `PUT /api/v1/settings`: read/update `org_settings.settings` JSONB (`defaultLocale`, `defaultBackend`, `defaultModel`, `defaultReviewerModel`, `routingPresets`). Each routing preset supports `{ id, name, backend, model, reviewerBackend?, reviewerModel?, wireApi?, gatewayRoute? }`. Reject payloads containing suspicious secret keys (`apiKey`, `secretKey`, `accessToken`, `sk-...`) fail-closed with `400`.
     - `PATCH /api/v1/projects/:id`, `DELETE /api/v1/projects/:id`: org-scoped project metadata update (branch, instance, repoId, secretRef, localRepoPath) and deletion. Validate `forgeSecretRef` with `/^(env|vault|kms):\/\/[^\s]+$/`.
     - `POST /api/v1/projects/:id/test-connection`: checks project reachability (local git repo check when `localRepoPath` exists, or `GitForgeAdapter` check) and returns `{ ok, latencyMs, defaultBranch, headSha?, message }`.
     - `GET /api/v1/projects/:id/refs`: returns `{ projectId, defaultBranch, headSha, refs }` (reading local git refs when `localRepoPath` exists, or returning default branch metadata) so the UI can pre-fill rebase target SHAs.
     - `GET /api/v1/settings/trackers`, `POST /api/v1/settings/trackers`, `PATCH /api/v1/settings/trackers/:id`, `DELETE /api/v1/settings/trackers/:id`, `POST /api/v1/settings/trackers/:id/test`: full CRUD + connection check on `tracker_connections` (`jira`, `linear`, `github`, `gitlab`, `gitea`), strictly validating `secretRef` matches `/^(env|vault|kms):\/\/[^\s]+$/`.
     - `PUT /api/v1/capacity/policy`: updates org `quota_policies` (engineering concurrency limits with positive integer validation) and returns the updated policy.
     - `DELETE /api/v1/capacity/locks/:lockKey`: releases a stuck resource lock for the org and appends an `audit_events` record (`resource_lock_released`).
     - `POST /api/v1/templates` and `PATCH /api/v1/templates/:id`: validate a declarative SOP workflow definition via existing contract validation and register/toggle template availability.
2. **`apps/control-plane/src/app.ts`**:
   - Wire `registerSettingsRoutes(...)` into `buildControlPlaneApp`.
   - Validate `forgeSecretRef` on `POST /api/v1/projects` using single-backslash `/^(env|vault|kms):\/\/[^\s]+$/` when provided (accepting e.g. `vault://projects/settings` while rejecting raw secrets).
   - Refine `GET /api/v1/auth/status` so it stays publicly accessible (never 401) while optionally checking an incoming session cookie or `aid_pat_` PAT non-fatally to return accurate `authenticated: true | false` (plus `authenticated: true` in `dev` mode).
   - Extend the SPA fallback routes array to include `/inbox`, `/runs`, `/settings`, `/settings/*`, `/login`, and `/setup` alongside existing routes (`/fleet`, `/reviews`, `/specs`, `/issues`, `/templates`, `/capacity`, `/runs/*`).
   - Enforce RBAC in `onRequest` so `PUT /api/v1/capacity/policy` and `DELETE /api/v1/capacity/locks/*` require `org_admin` in non-dev auth modes.
3. **`apps/control-plane/src/settings-routes.test.ts`**:
   - Test `GET/PUT /api/v1/settings` + routing presets + secret rejection (`400`).
   - Test project `POST` (valid `vault://projects/settings` accepted, raw secret rejected), `PATCH`, `DELETE`, `test-connection`, and `refs`.
   - Test `tracker_connections` CRUD + fail-closed rejection of raw secrets.
   - Test `PUT /api/v1/capacity/policy` (valid bounds + invalid bounds `400` + `org_admin` RBAC in `local` mode) and `DELETE /api/v1/capacity/locks/:lockKey` audit trail.
   - Test `POST /api/v1/templates` and `PATCH /api/v1/templates/:id`.
   - Test `GET /api/v1/auth/status` returns `authenticated: false` unauthenticated and `authenticated: true` with a valid session cookie in `local` mode.

## Acceptance Criteria
1. All Settings Hub backend CRUD endpoints (`settings`, `projects`, `trackers`, `capacity/policy`, `capacity/locks`, `templates`) work cleanly in both PostgreSQL (`withOrgTransaction`) and in-memory modes, enforcing zero-secret and RBAC invariants.
2. `GET /api/v1/auth/status` accurately reflects valid session/PAT authentication without failing closed for anonymous callers, and `forgeSecretRef` validation accepts valid refs containing `s` (e.g. `vault://projects/settings`).
3. SPA fallback in `apps/control-plane/src/app.ts` covers `/inbox`, `/runs`, `/settings`, `/settings/*`, `/login`, and `/setup`.
4. Verification commands pass cleanly.
