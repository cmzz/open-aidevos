# Tasks: 052b-fix-six-live-ui-wiring-bugs

- [ ] Export and wire `parseSseEventEnvelope` in `apps/web/src/lib/workspace.tsx` to unwrap nested `{ type, payload }` SSE messages.
- [ ] Add `getRunLogs` and `publishNow` support in `apps/web/src/lib/api.ts`, and type `syncSpecs` return fields accurately.
- [ ] Hydrate `/runs/:id/logs` and pass `publishNow: true` in `apps/web/src/features/cockpit/RunWorkbenchPage.tsx` and `apps/web/src/features/reviews/ReviewQueuePage.tsx`.
- [ ] Add `id: string` to `IssueIntake` in `apps/web/src/lib/types.ts` and pass `decomposeTarget.id` in `apps/web/src/features/issues/IssuesPage.tsx`.
- [ ] Fix `Sync from Git` toast counts in `apps/web/src/features/specs/SpecsPage.tsx`.
- [ ] Add unit tests in `apps/web/src/ui-gap-closure.test.ts` and run `pnpm build`, `pnpm typecheck`, and `pnpm --filter @aidevos-open/web test`.
