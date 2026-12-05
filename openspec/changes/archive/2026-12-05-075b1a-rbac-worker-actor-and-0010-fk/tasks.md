# Tasks for Change 075b1a

- [ ] 1. Fix composite `FOREIGN KEY (org_id, spec_run_id) REFERENCES runs(org_id, id) ON DELETE SET NULL` in `packages/db/migrations/0010_v031_hardening.sql` and update `packages/db/src/schema.test.ts`.
- [ ] 2. Update `isReviewerMutationRoute` (allow `operator` or `approver` and include defect comment/attachment routes; keep `/approve`/`/reject` strict `approver`), replace `resolveActor(request)` with `'control-plane-publisher'` in `/api/v1/worker/complete`, and return `user`/`membership`/`authMethod` in OIDC `GET /api/v1/auth/me` in `apps/control-plane/src/app.ts`.
- [ ] 3. Add unit tests in `apps/control-plane/src/collaboration-routes.test.ts` and `apps/control-plane/src/app.test.ts`, then run `pnpm build`, `pnpm typecheck`, `pnpm --filter @aidevos-open/db test`, and `pnpm --filter @aidevos-open/control-plane test`.
