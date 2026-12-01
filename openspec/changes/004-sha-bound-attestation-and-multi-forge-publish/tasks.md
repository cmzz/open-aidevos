# Tasks

- [ ] Implement canonical Git binary diff extractor (`git -c diff.external= diff --binary --no-textconv base..head`) and bundle integrity verifier in `packages/evidence/src/git-diff.ts`.
- [ ] Implement safe `GIT_ASKPASS` exact-ref push runner (`packages/forge/src/git-push.ts`) with `core.hooksPath=/dev/null`, `http.followRedirects=false`, and full secret redaction.
- [ ] Complete `pushExact`, `upsertReview`, and `writeCheck` live execution wiring for `github`, `ghe`, `gitlab`, and `gitea` in `packages/forge`.
- [ ] Implement `POST /api/v1/runs/:id/approve`, `POST /api/v1/runs/:id/reject`, and the `TrustedPublisher` reconciler in `apps/control-plane`.
- [ ] Add fault-injection tests: tampered bundle, stale-generation approval, post-push disconnect, and post-PR-create timeout (verifying 0 fake publishes and max 1 active PR per generation).
- [ ] Verify with `pnpm build && pnpm typecheck && pnpm test`.
