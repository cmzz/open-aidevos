# Tasks: 058b-interactive-issues-specs-and-review-workbench

## Implementation Tasks
- [ ] Update `apps/web/src/lib/types.ts` and `apps/web/src/lib/api.ts` with typed collaboration models and API methods (`createTopicIntake`, `clarifyIssueIntake`, `reviseSpecIntake`, `getSpecFiles`, `listRunComments`, `addRunComment`, `requestRunChanges`).
- [ ] Update `apps/web/src/lib/locales/en-US.ts` and `apps/web/src/lib/locales/zh-CN.ts` with full paired bilingual strings for Unified Inbox, Topic Composer, Clarification Q&A, Spec Reader, 7 Anti-Slop Gates, Inline Diff Comments, Request Changes, Rebase HEAD picker, and `RunWorkbenchPage`.
- [ ] Polish `apps/web/src/components/shell/AppShell.tsx` (single-line collapsed locale chip) and `apps/web/src/features/settings/SettingsLayout.tsx` (single-backslash `secretRef` HTML pattern, active-only primary locale button, `Wire API` select with `responses`/`chat`).
- [ ] Upgrade `apps/web/src/components/domain/UnifiedDiffViewer.tsx` with line numbers, clickable `+` inline comment composer, anchored comment threads, and i18n labels.
- [ ] Upgrade `apps/web/src/features/reviews/ReviewQueuePage.tsx` into the 3-tab Unified Action Inbox (Clarifications, Draft Spec PRs, Code PR Reviews with Request Changes `g+1`).
- [ ] Upgrade `apps/web/src/features/issues/IssuesPage.tsx` with New Topic/Issue composer modal, inline Clarification Q&A, Draft Spec revision feedback, and 7 Anti-Slop Gates matrix.
- [ ] Upgrade `apps/web/src/features/specs/SpecsPage.tsx` with full OpenSpec file tabs reader inside the Spec Inspection Drawer and quick single-spec dispatch.
- [ ] Upgrade `apps/web/src/features/cockpit/RunWorkbenchPage.tsx` with full i18n, `/runs` back navigation, Generation Switcher, 1-click Rebase to latest branch HEAD via `getProjectRefs`, inline diff commenting, and Request Changes (`g+1`) modal.
- [ ] Create `apps/web/src/collaboration-workbench.test.ts` testing collaboration API wiring, inbox partitioning, 7-gate matrix extraction, diff comment grouping, Settings QA fixes, and locale parity.

## Verification
- `pnpm --filter @aidevos-open/web typecheck`
- `pnpm --filter @aidevos-open/web test`
- `pnpm --filter @aidevos-open/web build`
