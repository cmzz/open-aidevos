# OpenSpec Change: 047a-cp-capacity-api-and-worker-auditor-wiring

## Why

Two immediate runtime wiring gaps remain after landing the redesigned 6-domain Fleet Console (`3930acc`) and Wave 10's Built-in Spec Auditor module (`046`):

1. **Missing `GET /api/v1/capacity` endpoint**: The new `CapacityPage` (`apps/web/src/features/governance/CapacityPage.tsx`) requests `GET /api/v1/capacity` expecting `CapacitySnapshot` (`{ quotaPolicies, activeRuns, queuedRuns, activeLocks }`), which currently returns HTTP `404` from Control Plane.
2. **Worker `cross_review` still uses the old prototype one-liner prompt**: `apps/worker/src/index.ts` has not yet wired `buildSpecAuditorMissionPrompt`, `formatSpecAuditorFeedback`, and `resolveReviewerModel` from `apps/worker/src/spec-auditor.ts`, nor does it pass `requireHeterogeneousModel: true` with real `implementerModelRoute` / `reviewerModelRoute` so same-CLI heterogeneous reviews (e.g. `codex` + `mimo` vs `codex` + `gpt`) work in production.

## What Changes

1. **Implement `GET /api/v1/capacity` in `apps/control-plane/src/app.ts`**:
   - Return org-scoped engineering capacity snapshot matching `CapacitySnapshot`:
     - `quotaPolicies`: rows from `quota_policies` (under org-scoped RLS transaction when PG is enabled; sensible engineering default policy `{ id: 'default', scope: 'org', maxConcurrentRuns: 10, maxConcurrentTasks: 20, maxReworkLoops: 2, sandboxTimeoutSec: 900 }` when none configured or in memory mode).
     - `activeRuns`: count of org runs in `'running' | 'publishing' | 'awaiting_review'`.
     - `queuedRuns`: count of org runs in `'queued'`.
     - `activeLocks`: rows from `resource_locks` where `lease_until > now()` (`{ lockKey, runId, taskId, leaseEpoch, leaseUntil }`) under org-scoped PG RLS, or `[]` in memory mode.
   - Zero commercialization/billing fields — strictly engineering capacity and resource-lock observability.
   - Also enrich `/api/v1/worker/claim` on `cross_review` tasks (when `task.nodeKey === 'cross_review' || task.input.readOnly`) with `implementerBackend` and `implementerModel` extracted from the run's `implement` task input so worker's heterogeneous model-family check has exact implementer metadata.
2. **Wire `spec-auditor.ts` into `apps/worker/src/index.ts` (`cross_review` branch)**:
   - Replace the 1-line placeholder review prompt with `buildSpecAuditorMissionPrompt({ workdir: reviewDir, specChangeKey: run.specChangeKey, generation: run.generation, baseSha: run.baseSha, headSha: run.headSha, declaredTargetPaths: task.input.targetPaths })`.
   - Resolve reviewer model via `resolveReviewerModel(task.input, process.env)` (falling back to `process.env.CODEX_MODEL ?? process.env.DEFAULT_AGENT_MODEL ?? 'auto/gpt-5.6-sol'` if unset) and pass `implementerModelRoute` + `reviewerModelRoute` + `requireHeterogeneousModel: true` into `evaluateCrossModelGate(...)`.
   - On completion, include `logs: formatSpecAuditorFeedback(report, gate)` in `output` (alongside `crossModelReview: report` and `gate`) so failed audits inject exact failed Acceptance Criteria and blocker findings into `g+1` `previousFailureFeedback`!
3. **Tests (`apps/control-plane/src/capacity-api.test.ts` and `apps/worker/src/cross-review-wiring.test.ts`)**:
   - `apps/control-plane/src/capacity-api.test.ts`: test `GET /api/v1/capacity` returns HTTP 200 with `{ quotaPolicies, activeRuns, queuedRuns, activeLocks }`, reflects real queued/running org runs accurately, and isolates tenants across organizations.
   - `apps/worker/src/cross-review-wiring.test.ts`: test `runWorkerOnce` on a `cross_review` task using `FakeSandboxProvider`:
     - Verifies the prompt passed to the `:ro` sandbox includes `proposal.md`, `tasks.md`, `AGENTS.md`, and diff context;
     - Verifies a same-CLI heterogeneous reviewer (`codex` + `1zheai/mimo-v2.6-pro` implementer, `codex` + `auto/gpt-5.6-sol` reviewer) approving passes with `status: 'succeeded'`;
     - Verifies a reviewer flagging a failed criterion / fail-open risk fails `cross_review` with structured rework feedback in `output.logs` and `output.crossModelReview`.

## Acceptance Criteria

1. `GET /api/v1/capacity` returns HTTP 200 with org-scoped `{ quotaPolicies, activeRuns, queuedRuns, activeLocks }` (zero commercialization fields) in both PG and in-memory modes.
2. `apps/worker/src/index.ts` wires `buildSpecAuditorMissionPrompt`, `formatSpecAuditorFeedback`, and `resolveReviewerModel` into `cross_review`, supports same-CLI heterogeneous model families, and sends actionable rework feedback in `output.logs` when rejected.
3. All tests in `apps/control-plane/src/capacity-api.test.ts` and `apps/worker/src/cross-review-wiring.test.ts` pass cleanly.
4. `pnpm build`, `pnpm typecheck`, `pnpm --filter @aidevos-open/control-plane test`, and `pnpm --filter @aidevos-open/worker test` pass cleanly.

## Target Paths

- `apps/control-plane/src/app.ts`
- `apps/control-plane/src/capacity-api.test.ts`
- `apps/worker/src/index.ts`
- `apps/worker/src/cross-review-wiring.test.ts`

## Verification Commands

- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/control-plane test`
- `pnpm --filter @aidevos-open/worker test`
