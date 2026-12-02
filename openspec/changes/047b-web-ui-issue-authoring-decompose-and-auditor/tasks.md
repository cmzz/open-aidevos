# Tasks: 047b-web-ui-issue-authoring-decompose-and-auditor

- [ ] Update `apps/web/src/lib/api.ts` so `triggerIssueAction` defaults `enqueueSpecAuthoring: true`, and add `decomposeIssueIntake`, `reapExpiredLeases`, and `validateTemplate`.
- [ ] Create `apps/web/src/auditor-view.ts` parsing `criteriaVerdicts`, `antiLazinessChecks`, and `antiLaziness` violations from run evidence.
- [ ] Update `apps/web/src/features/issues/IssuesPage.tsx` with `Draft Spec PR` link, triage summary, and `Decompose (1 -> N)` modal.
- [ ] Update `apps/web/src/features/cockpit/RunWorkbenchPage.tsx` to render Spec Auditor `criteriaVerdicts` and Anti-Laziness violations.
- [ ] Update `apps/web/src/features/governance/CapacityPage.tsx` (`Reap Expired Leases`) and `apps/web/src/features/governance/TemplatesPage.tsx` (`Validate Contract` declarative JSON modal).
- [ ] Add `apps/web/src/ui-gap-closure.test.ts` and verify with `pnpm build`, `pnpm typecheck`, and `pnpm --filter @aidevos-open/web test`.
