# Proposal: Reviewer RBAC Alignment & End-to-End Worker Gateway Routing

## Motivation

Two critical runtime gaps currently break real-world team collaboration and multi-upstream model routing:
1. In `apps/control-plane/src/app.ts`, the global `onRequest` RBAC hook requires `operator` for all non-GET routes outside `/approve|reject|request-changes`, blocking `reviewer`/`approver` users with HTTP 403 before they ever reach line-anchored review comment, clarification, spec-revision, defect, or snapshot-confirmation handlers. In addition, `resolveRequirementRole()` omits mapping `approver` to `reviewer` in `AUTH_MODE=oidc`.
2. In `apps/worker/src/index.ts`, `buildGatewaySettings()` ignores per-task `gatewayRoute`, `wireApi`, and `LLM_GATEWAY_CA_BUNDLE`, so multi-upstream routes configured in Settings (`/routes/<routeId>/v1/*`) are never invoked during execution. Furthermore, selecting `backend: 'acp'` silently falls back to `codex` instead of failing explicitly.

## Target Paths

- apps/control-plane/src/app.ts
- apps/control-plane/src/collaboration-routes.test.ts
- apps/worker/src/index.ts
- apps/worker/src/index.test.ts

## Design

### 1. Control-Plane Reviewer RBAC & Gateway Route Propagation (`apps/control-plane/src/app.ts`)

- Update `onRequest` RBAC classification so reviewer-scoped mutation routes require `approver` (which `reviewer`, `maintainer`, and `owner` satisfy) instead of `operator`:
  - `POST /api/v1/runs/:id/comments`
  - `POST /api/v1/projects/:projectId/issue-intakes/:intakeId/(clarify|revise-spec)`
  - `POST /api/v1/requirements/:slug/snapshots/:snapshotId/(confirm|preview-token)`
  - `POST /api/v1/requirements/:slug/context-token`
  - `POST|PATCH|DELETE /api/v1/requirements/:slug/comments` and `/comments/:commentId`
  - `POST|PATCH /api/v1/requirements/:slug/defects` and `/defects/:defectId`
- Update `resolveRequirementRole()` so `hasRequiredRole(identity, 'approver')` resolves to `'reviewer'` (between `'operator' -> 'maintainer'` and fallback `'viewer'`).
- Accept optional `gatewayRoute?: string`, `wireApi?: 'responses' | 'chat'`, and `reviewerGatewayRoute?: string` on `POST /api/v1/runs` and `POST /api/v1/batches`, forwarding `gatewayRoute` and `wireApi` onto the dispatched agent task inputs (`implement` / `cross_review`).

### 2. Worker Multi-Upstream Gateway Routing, CA Bundle & Explicit `acp` Rejection (`apps/worker/src/index.ts`)

- Export `resolveGatewayEndpointForRoute(baseEndpoint: string | undefined, backend: CoderBackendName, gatewayRoute?: string): string | undefined` and `buildGatewaySettings(...)` for direct unit testing.
- When `gatewayRoute` is a non-empty string (trimming optional leading `/routes/` prefix and slashes), construct `${origin}/routes/${encodeURIComponent(routeId)}/v1` for OpenAI-compatible backends (`codex`, `opencode`, `internal-cli`) and `${origin}/routes/${encodeURIComponent(routeId)}` for `claude-code` (whose SDK appends `/v1/messages`). Reject malformed route IDs containing path traversal (`..` or `/`).
- Honor per-task `wireApi` (`'responses' | 'chat'`) when provided on `task.input`, falling back to `process.env.CODEX_WIRE_API`.
- Pass `caBundleMount: process.env.LLM_GATEWAY_CA_BUNDLE` into `buildGatewayRuntimeEnv` when configured.
- In agent execution paths (`implement`, `cross_review`, and `issue-roles` dispatch), fail closed with an explicit error (`UNSUPPORTED_CODER_BACKEND: acp backend is not implemented`) when `backend === 'acp'` instead of silently running `codex`.

### 3. Tests

- Extend `apps/control-plane/src/collaboration-routes.test.ts` to verify that a `reviewer` (`approver` role) in `AUTH_MODE=local` and `AUTH_MODE=oidc` can post line-anchored run review comments, confirm requirement snapshots, and post requirement comments/defects without hitting 403, while remaining blocked from `operator`-only mutations (such as creating products or dispatching runs) and `org_admin` routes.
- Extend `apps/worker/src/index.test.ts` to verify `resolveGatewayEndpointForRoute` / `buildGatewaySettings` with named routes (OpenAI & Anthropic backends), per-task `wireApi`, `LLM_GATEWAY_CA_BUNDLE`, path traversal rejection, and explicit failure for `acp`.

## Acceptance Criteria

1. In `AUTH_MODE=local` and `AUTH_MODE=oidc`, a user with `reviewer` / `approver` role succeeds on review comments, clarifications, spec revisions, snapshot confirmations, and requirement comments/defects, and `resolveRequirementRole` maps `approver` to `'reviewer'`.
2. `POST /api/v1/runs` and `POST /api/v1/batches` propagate `gatewayRoute` and `wireApi` into agent task inputs.
3. `apps/worker/src/index.ts` routes agent requests through `/routes/<routeId>/v1` (or `/routes/<routeId>` for `claude-code`) when `task.input.gatewayRoute` is specified, honors `task.input.wireApi` and `LLM_GATEWAY_CA_BUNDLE`, and rejects `backend: 'acp'` fail-closed instead of silently falling back to `codex`.
4. All workspace builds, typechecks, control-plane tests, and worker tests pass cleanly.

## Verification

- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/control-plane test`
- `pnpm --filter @aidevos-open/worker test`
