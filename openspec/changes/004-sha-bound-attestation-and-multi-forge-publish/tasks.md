# Tasks

- [x] Implement canonical Git binary diff extractor (`git -c core.hooksPath=/dev/null diff --no-ext-diff --binary --no-textconv base..head`) in `packages/evidence/src/git-diff.ts`.
- [x] Implement safe `GIT_ASKPASS` exact-ref push runner (`packages/forge/src/git-push.ts`) with `core.hooksPath=/dev/null`, `http.followRedirects=false`, and full secret redaction.
- [x] Wire `pushExact`, `upsertReview`, and `writeCheck` contracts for `github`, `ghe`, `gitlab`, and `gitea` in `packages/forge`.
- [x] Implement `POST /api/v1/runs/:id/approve`, `POST /api/v1/runs/:id/reject`, and the `TrustedEvidenceAndPublisher` reconciler in `apps/control-plane`.
- [x] Add fault-injection tests: stale-generation approval blocked fail-closed (0 Forge calls) and post-MR-create network drop reconciles cleanly to 1 MR.
- [x] Verify with `pnpm build && pnpm typecheck && pnpm test`.
