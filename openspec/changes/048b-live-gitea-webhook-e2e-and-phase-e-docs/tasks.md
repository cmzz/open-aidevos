# Tasks: 048b-live-gitea-webhook-e2e-and-phase-e-docs

- [ ] Implement `scripts/verify-issue-to-spec-webhook-e2e.mjs` with `--self-check` offline mode (real git repo + `buildControlPlaneApp` + HMAC `X-Gitea-Signature` `review_merged` webhook verifying both fail-closed 412 mismatch and verified Landing Proof -> auto-impl dispatch) and live Compose mode.
- [ ] Add `"verify:issue-webhook-e2e"` script entry to `package.json`.
- [ ] Update `README.md`, `CHANGELOG.md`, and `docs/quickstart.md` with Wave 10–12 capabilities (`Anti-Laziness`, `Spec Auditor`, `GET /api/v1/capacity`, 6-domain Fleet Console, `verify:issue-webhook-e2e`), preserving Zero Commercialization invariants.
- [ ] Extend `packages/openspec/src/docs-guard.test.ts` to guard `scripts/verify-issue-to-spec-webhook-e2e.mjs`, `package.json`, and Phase E docs.
- [ ] Run `pnpm build`, `pnpm typecheck`, `pnpm --filter @aidevos-open/openspec test`, and `pnpm verify:issue-webhook-e2e -- --self-check`.
