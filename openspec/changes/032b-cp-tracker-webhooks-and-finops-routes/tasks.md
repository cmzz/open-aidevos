# Tasks: 032b Control-Plane Jira/Linear Tracker Webhooks, FinOps Guard & `1 -> N` Decomposition Route

- [ ] Implement `registerTrackerRoutes` in `apps/control-plane/src/tracker-routes.ts` covering `POST /api/v1/webhooks/tracker/:trackerKind` (pre-fanout FinOps guard + fail-closed HMAC verify + idempotent `issue_intakes` upsert) and `POST /api/v1/projects/:id/issue-intakes/:intakeId/decompose`
- [ ] Wire `registerTrackerRoutes` and optional `trackerWebhookSecrets` / `triageCapacityPolicy` into `apps/control-plane/src/app.ts`
- [ ] Add Fastify integration tests in `apps/control-plane/src/tracker-routes.test.ts` and verify using `proposal.md` commands
