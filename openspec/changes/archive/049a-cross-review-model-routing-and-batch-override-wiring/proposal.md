# OpenSpec Change: 049a-cross-review-model-routing-and-batch-override-wiring

## Why

Inspecting the live Control Plane, Worker, Web UI, and Compose wiring ahead of running live heterogeneous `cross-model-hardening` workflows uncovered three real runtime integration bugs:

1. **Logical route aliases leak as literal `--model` flags in `resolveReviewerModel`**: In `apps/worker/src/spec-auditor.ts`, `resolveReviewerModel(taskInput, env)` falls back to `taskInput.modelRoute` (`"review-independent"`). When `REVIEWER_AGENT_MODEL` is unset, the worker invokes `codex --model review-independent`, which upstream LLM routers reject as an unknown model; meanwhile, `apps/worker/src/index.ts` falls back to `CODEX_MODEL` / `DEFAULT_AGENT_MODEL`, which collides with the implementer's own model and triggers same-model rejection.
2. **Compose omits reviewer model environment variables**: `docker-compose.yml` does not forward `REVIEWER_AGENT_MODEL` or `CROSS_REVIEW_MODEL` into `worker.environment`, preventing live Compose stacks from configuring an independent reviewer model family without rebuilding images.
3. **Web UI `SpecsPage` Backend/Model overrides are silently dropped by Control Plane**: `apps/web/src/lib/api.ts` sends `backendOverride` and `modelOverride` to `POST /api/v1/batches`, while `apps/control-plane/src/app.ts` only reads `agentBackend` and `agentModel` (and has no `reviewerModel` override for `cross_review` nodes).

## What Changes

1. **Fix reviewer model resolution (`apps/worker/src/spec-auditor.ts` & `apps/worker/src/index.ts`)**:
   - In `apps/worker/src/spec-auditor.ts`: treat known logical route aliases (`review-independent`, `coding-primary`, `triage-primary`, `spec-authoring`) as non-concrete model identifiers in `resolveReviewerModel(taskInput, env)`:
     - Resolution order: `taskInput.model` -> `env.REVIEWER_AGENT_MODEL` -> `env.CROSS_REVIEW_MODEL` -> `taskInput.modelRoute` (ONLY if it is NOT a logical route alias) -> `undefined`.
   - In `apps/worker/src/index.ts`: in the `cross_review` branch, resolve `reviewerModel` via `resolveReviewerModel(task.input, process.env) ?? 'auto/gpt-5.6-sol'` (do NOT fall back to `CODEX_MODEL` or `DEFAULT_AGENT_MODEL`, which belong to the implementer).
   - Also forward `implementerModel` cleanly from `task.input.implementerModel ?? process.env.DEFAULT_AGENT_MODEL ?? process.env.CODEX_MODEL` into `evaluateCrossModelGate` so heterogeneous same-CLI comparison always compares the real implementer model against the real reviewer model!
2. **Forward reviewer model env vars in `docker-compose.yml`**:
   - Add `REVIEWER_AGENT_MODEL: ${REVIEWER_AGENT_MODEL:-auto/gpt-5.6-sol}` and `CROSS_REVIEW_MODEL: ${CROSS_REVIEW_MODEL:-}` to `worker.environment` in `docker-compose.yml` (keeping all zero-secret sandbox invariants intact).
3. **Fix `POST /api/v1/batches` override wiring (`apps/control-plane/src/app.ts`, `apps/control-plane/src/orchestrator-store.ts`, `apps/web/src/lib/api.ts`)**:
   - In `apps/control-plane/src/app.ts`: accept BOTH `agentBackend` / `backendOverride` and `agentModel` / `modelOverride`, plus optional `reviewerModel` on `POST /api/v1/batches` (and `POST /api/v1/runs`).
   - In `apps/control-plane/src/orchestrator-store.ts`: extend `agentOverride` with optional `reviewerModel?: string`, applying `reviewerModel` ONLY to read-only review agent tasks (`t.kind === 'agent' && Boolean(t.input.readOnly)`) in both in-memory and PostgreSQL run creation paths (never overwriting `implement` with `reviewerModel`, and never overwriting `cross_review` with `implement`'s `model`).
   - In `apps/web/src/lib/api.ts`: update `dispatchBatch` to send `agentBackend: payload.backendOverride` and `agentModel: payload.modelOverride` (while preserving the TypeScript method signature and optional `reviewerModel?: string`).
4. **Tests (`apps/worker/src/spec-auditor.test.ts`, `apps/control-plane/src/batch-override.test.ts`, `apps/web/src/ui-gap-closure.test.ts`)**:
   - `apps/worker/src/spec-auditor.test.ts`: test that `resolveReviewerModel` ignores logical route alias `'review-independent'` when env is unset, honors `REVIEWER_AGENT_MODEL` and `CROSS_REVIEW_MODEL`, honors explicit `taskInput.model`, and accepts concrete `modelRoute` values like `'auto/gpt-5.6-sol'`.
   - `apps/control-plane/src/batch-override.test.ts`: test `POST /api/v1/batches` with both `{ agentBackend, agentModel, reviewerModel }` and `{ backendOverride, modelOverride }` on `cross-model-hardening`, verifying `implement` receives the implementer backend/model while read-only `cross_review` receives `reviewerModel` and is NOT clobbered by `implement`'s model!
   - `apps/web/src/ui-gap-closure.test.ts`: test `dispatchBatch` serializes `agentBackend` and `agentModel` onto the `POST /api/v1/batches` request payload.

## Acceptance Criteria

1. `resolveReviewerModel` never returns logical route aliases (`review-independent`, `coding-primary`, `triage-primary`, `spec-authoring`) as literal CLI `--model` names, and `apps/worker/src/index.ts` falls back to `'auto/gpt-5.6-sol'` without colliding with `DEFAULT_AGENT_MODEL`/`CODEX_MODEL`.
2. `docker-compose.yml` forwards `REVIEWER_AGENT_MODEL` and `CROSS_REVIEW_MODEL` into `worker.environment`.
3. `POST /api/v1/batches` honors both `agentBackend`/`backendOverride`, `agentModel`/`modelOverride`, and `reviewerModel`, keeping `implement` and read-only `cross_review` models cleanly separated in both in-memory and PostgreSQL paths.
4. `apps/web/src/lib/api.ts` sends `agentBackend` and `agentModel` cleanly in `dispatchBatch`.
5. `pnpm build`, `pnpm typecheck`, `pnpm --filter @aidevos-open/worker test`, `pnpm --filter @aidevos-open/control-plane test`, and `pnpm --filter @aidevos-open/web test` all pass cleanly.

## Target Paths

- `apps/worker/src/spec-auditor.ts`
- `apps/worker/src/spec-auditor.test.ts`
- `apps/worker/src/index.ts`
- `docker-compose.yml`
- `apps/control-plane/src/orchestrator-store.ts`
- `apps/control-plane/src/app.ts`
- `apps/control-plane/src/batch-override.test.ts` (new)
- `apps/web/src/lib/api.ts`
- `apps/web/src/ui-gap-closure.test.ts`

## Verification Commands

- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/worker test`
- `pnpm --filter @aidevos-open/control-plane test`
- `pnpm --filter @aidevos-open/web test`
