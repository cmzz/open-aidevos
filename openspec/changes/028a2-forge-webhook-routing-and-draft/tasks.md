# Tasks: 028a2 Forge Header Webhook Routing, Deterministic Keys & Gitea Draft Support

- [ ] Route webhooks explicitly by `x-github-event`, `object_kind`, and `x-gitea-event` in `packages/forge/src/index.ts`
- [ ] Replace `randomUUID()` webhook delivery fallbacks with deterministic `sha256(forgeKind + ':' + repoId + ':' + eventHeader + ':' + rawBody)`
- [ ] Add `'DELETE'` to `ForgeHttpClient` and prepend `Draft: ` once on `GiteaForgeAdapter.upsertReview` when `intent.draft === true`
- [ ] Add unit tests in `packages/forge/src/index.test.ts` and verify using `proposal.md` commands
