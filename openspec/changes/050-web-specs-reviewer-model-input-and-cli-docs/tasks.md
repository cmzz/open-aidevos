# Tasks: 050-web-specs-reviewer-model-input-and-cli-docs

- [ ] Add `apps/web/src/features/specs/dispatch-payload.ts` exporting `supportsReviewerModelOverride` and `buildBatchDispatchPayload`.
- [ ] Wire `reviewerModelOverride` input and `buildBatchDispatchPayload` into `apps/web/src/features/specs/SpecsPage.tsx`.
- [ ] Add unit tests for `supportsReviewerModelOverride` and `buildBatchDispatchPayload` in `apps/web/src/ui-gap-closure.test.ts`.
- [ ] Document the full operator CLI loop (`capacity`, `dispatch` flags, `approve`, `reject`) and Helm template rendering in `docs/quickstart.md`.
- [ ] Run `pnpm build`, `pnpm typecheck`, `pnpm --filter @aidevos-open/web test`, and `pnpm --filter @aidevos-open/openspec test`.
