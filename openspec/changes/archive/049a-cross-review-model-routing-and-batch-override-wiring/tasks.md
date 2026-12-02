# Tasks: 049a-cross-review-model-routing-and-batch-override-wiring

- [ ] Update `resolveReviewerModel` in `apps/worker/src/spec-auditor.ts` to skip logical route aliases (`review-independent`, `coding-primary`, `triage-primary`, `spec-authoring`) and prefer concrete model names / `REVIEWER_AGENT_MODEL` / `CROSS_REVIEW_MODEL`.
- [ ] Update `apps/worker/src/index.ts` `cross_review` branch to fall back to `'auto/gpt-5.6-sol'` (not `CODEX_MODEL`/`DEFAULT_AGENT_MODEL`) and pass the real implementer model to `evaluateCrossModelGate`.
- [ ] Forward `REVIEWER_AGENT_MODEL` and `CROSS_REVIEW_MODEL` into `worker.environment` in `docker-compose.yml`.
- [ ] Update `apps/control-plane/src/orchestrator-store.ts` and `apps/control-plane/src/app.ts` to accept `agentBackend`/`backendOverride`, `agentModel`/`modelOverride`, and `reviewerModel` on batch/run dispatch, routing `reviewerModel` only to read-only review agent tasks.
- [ ] Update `apps/web/src/lib/api.ts` `dispatchBatch` to send `agentBackend` and `agentModel` (and optional `reviewerModel`).
- [ ] Add/update unit tests in `apps/worker/src/spec-auditor.test.ts`, `apps/control-plane/src/batch-override.test.ts`, and `apps/web/src/ui-gap-closure.test.ts`.
- [ ] Run `pnpm build`, `pnpm typecheck`, `pnpm --filter @aidevos-open/worker test`, `pnpm --filter @aidevos-open/control-plane test`, and `pnpm --filter @aidevos-open/web test`.
