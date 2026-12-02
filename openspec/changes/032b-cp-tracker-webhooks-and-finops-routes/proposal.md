# Proposal: Control-Plane Jira/Linear Tracker Webhooks, Pre-Fanout FinOps Guard & `1 -> N` Decomposition Route (Wave 9-2a)

## Why
With `parseWorkflowIssueIntakePolicy`, `evaluateTriageCapacityGuard`, `JiraIssueTrackerAdapter`, `LinearIssueTrackerAdapter`, and `planEpicSpecDecomposition` implemented in `@aidevos-open/issue-intake` (`032a`), Control Plane needs clean HTTP routes in a dedicated `tracker-routes.ts` module to accept signed Jira/Linear webhooks behind pre-fanout FinOps capacity guardrails and expose `1 Issue -> N OpenSpecs` Epic decomposition lineage.

## What Changes
- **Dedicated Control-Plane Tracker Module (`apps/control-plane/src/tracker-routes.ts`, wired via `registerTrackerRoutes` in `apps/control-plane/src/app.ts`)**:
  - `POST /api/v1/webhooks/tracker/:trackerKind` (`trackerKind` in `'jira' | 'linear'`):
    - Enforce pre-fanout sliding-window rate & daily triage capacity cap via `evaluateTriageCapacityGuard` BEFORE reading external tracker APIs or mutating state (returning HTTP `429` with structured reason + `Retry-After` on exhaustion, recording an audit event).
    - Verify HMAC-SHA256 webhook signature fail-closed via `JiraIssueTrackerAdapter` / `LinearIssueTrackerAdapter` (returning HTTP `401` on invalid signature or missing secret).
    - Upsert org-scoped `issue_intakes` with `sourceKind: trackerKind`, canonical `reservedChangeKey`, and `phase: 'triage_queued'` idempotently, recording a `tracker_webhook_ingested` audit event.
  - `POST /api/v1/projects/:id/issue-intakes/:intakeId/decompose` (RBAC/OIDC-gated):
    - Validate child spec titles via `planEpicSpecDecomposition` (`1 Issue -> N OpenSpecs`, capped `<= 10`, canonical `<= 63` chars), persist `metadata.decomposedChangeKeys` on the intake, and return `{ intake, plan, linkedSpecs }` (joining any frozen specs whose `changeKey` matches the planned child keys).
  - Allow `ControlPlaneOptions` to inject optional `trackerWebhookSecrets` (`{ jira?: string; linear?: string }`) and `triageCapacityPolicy` overrides for clean unit/integration testing.
- **Integration Tests (`apps/control-plane/src/tracker-routes.test.ts`)**:
  - Add Fastify `app.inject()` integration tests covering:
    1. Invalid Jira/Linear HMAC signature -> HTTP `401` fail-closed (0 intakes created).
    2. Valid signed Jira & Linear webhooks -> idempotent `issue_intakes(sourceKind = 'jira' | 'linear')` creation.
    3. Pre-fanout rate burst / daily triage cap exhaustion -> HTTP `429` fail-closed before ingestion.
    4. `POST /api/v1/projects/:id/issue-intakes/:intakeId/decompose` -> persists canonical `1 -> N` child changeKeys and links matching frozen specs.

## Explicit Non-Goals
- Does NOT modify `apps/web` (owned in parallel by `032c`).
- Does NOT add any SaaS billing or commercialization fields (`AGENTS.md` Rule #1).

## Target Paths
- `apps/control-plane/src/tracker-routes.ts`
- `apps/control-plane/src/tracker-routes.test.ts`
- `apps/control-plane/src/app.ts`

## Acceptance Criteria
- `POST /api/v1/webhooks/tracker/:trackerKind` enforces pre-fanout FinOps rate/capacity limits (`429`) and fail-closed HMAC verification (`401`) before idempotently upserting `issue_intakes(sourceKind)`.
- `POST /api/v1/projects/:id/issue-intakes/:intakeId/decompose` persists and returns canonical `1 -> N` Epic decomposition lineage.
- All Control Plane builds, typechecks, and tests pass cleanly.

## Verification Commands
- `pnpm build`
- `pnpm --filter @aidevos-open/control-plane typecheck`
- `pnpm --filter @aidevos-open/control-plane test`
