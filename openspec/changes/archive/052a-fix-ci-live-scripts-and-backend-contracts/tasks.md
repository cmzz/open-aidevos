# Tasks: 052a-fix-ci-live-scripts-and-backend-contracts

- [ ] Update `scripts/verify-live-infra.mjs` to assert 3 migrations (`0001_initial`, `0002_runtime_hardening`, `0003_issue_intake`), verify `issue_intakes` RLS, and use `"node:22-alpine"`.
- [ ] Update `scripts/verify-e2e-live-pr.mjs` to use `"node:22-alpine"` and 13-table messaging.
- [ ] Update `GET /api/v1/runs/:id/evidence` in `apps/control-plane/src/app.ts` to honor `?generation=N` and return `selectedGeneration` + `availableGenerations`.
- [ ] Update `GET /api/v1/capacity` in `apps/control-plane/src/app.ts` to select and return all 5 `quota_policies` columns.
- [ ] Wire `JIRA_WEBHOOK_SECRET` and `LINEAR_WEBHOOK_SECRET` into `trackerWebhookSecrets` in `apps/control-plane/src/server.ts`.
- [ ] Update/extend `apps/control-plane/src/capacity-api.test.ts` and run `pnpm build`, `pnpm typecheck`, and `pnpm --filter @aidevos-open/control-plane test`.
