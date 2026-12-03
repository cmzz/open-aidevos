# Tasks: 062-issues-page-linear-master-detail-redesign

## Implementation Tasks
- [ ] Add bilingual keys for `/issues` phase filter tabs, search, compact gate progress, contextual actions, Detail Drawer sections, and Epic decomposition validation in `apps/web/src/lib/locales/en-US.ts` and `apps/web/src/lib/locales/zh-CN.ts`.
- [ ] Redesign `apps/web/src/features/issues/IssuesPage.tsx` into a clean Linear-grade Master-Detail layout with phase tabs, search bar, compact 2-line clickable rows with 1 contextual action button, and a full Slide-over Detail Drawer housing Clarification Q&A, Investigation Report, 2-column 7 Anti-Slop Gates checklist, and workflow actions while preserving existing exported helpers.
- [ ] Create `apps/web/src/issues-redesign.test.ts` testing `filterIssueIntakes`, `summarizeGateStates`, `resolvePrimaryIssueAction`, Detail Drawer wiring, and `en-US`/`zh-CN` key parity.

## Verification
- `pnpm --filter @aidevos-open/web typecheck`
- `pnpm --filter @aidevos-open/web test`
- `pnpm --filter @aidevos-open/web build`
