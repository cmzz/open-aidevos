# Tasks: 038b-wire-spec-authoring-lifecycle-into-cp

- [ ] Align `SpecAuthoringIssueIntakePhase` in `apps/control-plane/src/spec-authoring-lifecycle.ts` (and `spec-authoring-lifecycle.test.ts`) to canonical Postgres `IssueIntakePhase`, using `awaiting_clarification` + `metadata.triageCardPosted: true` on triage-only `post_triage`.
- [ ] Wire `agentOverride`, `captureSanitizedIssueSnapshot`, opt-in `enqueueSpecAuthoring` on `/author-spec`, `/api/v1/worker/claim` enrichment, and `/api/v1/worker/complete` `executeSpecAuthoringSystemTask` into `apps/control-plane/src/app.ts`.
- [ ] Add end-to-end Fastify integration test `apps/control-plane/src/spec-authoring-wiring.test.ts` proving `author-spec -> investigate -> post_triage -> author_spec -> verify_spec -> publish_spec_pr` end-to-end.
- [ ] Run `pnpm build`, `pnpm typecheck`, and `pnpm --filter @aidevos-open/control-plane test`.
