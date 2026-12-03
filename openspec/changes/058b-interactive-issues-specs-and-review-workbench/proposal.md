# Proposal: 058b-interactive-issues-specs-and-review-workbench

## Summary
Transform the Web Console from a mostly read-only dashboard into a full bilingual (`zh-CN` / `en-US`) interactive Human-AI Collaboration Workbench across all 4 primary views (`/inbox`, `/issues`, `/specs`, `/runs/:runId`) while fixing 4 UX details spotted in Wave 19 visual QA (`AppShell` collapsed locale chip, `SettingsLayout` active locale button, `Wire API` select, and single-backslash `secretRef` HTML pattern).

## Target Paths
- `apps/web/src/lib/types.ts`
- `apps/web/src/lib/api.ts`
- `apps/web/src/lib/locales/en-US.ts`
- `apps/web/src/lib/locales/zh-CN.ts`
- `apps/web/src/components/shell/AppShell.tsx`
- `apps/web/src/features/settings/SettingsLayout.tsx`
- `apps/web/src/components/domain/UnifiedDiffViewer.tsx`
- `apps/web/src/features/reviews/ReviewQueuePage.tsx`
- `apps/web/src/features/issues/IssuesPage.tsx`
- `apps/web/src/features/specs/SpecsPage.tsx`
- `apps/web/src/features/cockpit/RunWorkbenchPage.tsx`
- `apps/web/src/collaboration-workbench.test.ts`

## Design & Requirements
1. **Types & API Client (`apps/web/src/lib/types.ts`, `apps/web/src/lib/api.ts`)**:
   - Add interfaces for `ReviewComment`, `SpecFileEntry`, `SpecFilesResponse`, `CreateTopicIntakeInput`, `ClarifyIntakeInput`, `ReviseSpecInput`, and `RequestChangesInput`.
   - Add typed methods on `createApiClient`:
     - `createTopicIntake(projectId, input)` -> `POST /api/v1/projects/:id/issue-intakes`
     - `clarifyIssueIntake(projectId, intakeId, input)` -> `POST /api/v1/projects/:id/issue-intakes/:intakeId/clarify`
     - `reviseSpecIntake(projectId, intakeId, input)` -> `POST /api/v1/projects/:id/issue-intakes/:intakeId/revise-spec`
     - `getSpecFiles(projectId, specId)` -> `GET /api/v1/projects/:id/specs/:specId/files`
     - `listRunComments(runId, generation?)` -> `GET /api/v1/runs/:id/comments`
     - `addRunComment(runId, input)` -> `POST /api/v1/runs/:id/comments`
     - `requestRunChanges(runId, input)` -> `POST /api/v1/runs/:id/request-changes`
2. **Bilingual Copy (`en-US.ts` & `zh-CN.ts`)**:
   - Add 100% paired bilingual keys for every new interactive flow (Unified Inbox tabs, New Topic composer, Clarification Q&A, Draft Spec revision, Spec Markdown reader, 7 Anti-Slop Gates matrix, Inline Diff comments, Request Changes `g+1`, 1-click Rebase to HEAD, Generation switcher, and full `RunWorkbenchPage` localization).
3. **Wave 19 Visual QA Polish (`AppShell.tsx`, `SettingsLayout.tsx`)**:
   - In `AppShell.tsx`: when `collapsed === true`, render the language toggle as a clean single-line `中` / `EN` badge (never wrapping across two lines in the 56px rail) with tooltip.
   - In `SettingsLayout.tsx`:
     - Fix HTML `pattern` on `secretRef` inputs to single-backslash `pattern="^(env|vault|kms)://[^\s]+$"` so valid refs containing lowercase `s` (e.g. `vault://projects/settings`) pass HTML5 validation.
     - Ensure only the active locale button (`简体中文` vs `English`) uses `variant="primary"` while the inactive button uses `variant="secondary"`.
     - Replace the `Wire API` text input (which had misleading placeholder `openai`) with a `<Select>` offering blank (default), `responses`, and `chat`.
4. **Inline Diff Commenting (`UnifiedDiffViewer.tsx`)**:
   - Accept optional `comments?: ReviewComment[]`, `onAddComment?: (input: { filePath: string; lineNumber: number; body: string }) => Promise<void> | void`, and `canComment?: boolean`.
   - Render line numbers + a clickable `+` button on diff lines when `canComment` is true, opening an inline comment composer below that line, and display existing comments anchored to `filePath:lineNumber` cleanly inline.
   - Localize all empty/summary labels via `useI18n()`.
5. **Unified Action Inbox (`/inbox` — `ReviewQueuePage.tsx`)**:
   - Upgrade `/inbox` into a 3-tab Unified Action Inbox for the active workspace:
     - **待补充信息 / Clarifications**: lists project `issue-intakes` in `awaiting_clarification` with clarifying questions and an inline answer form calling `api.clarifyIssueIntake(...)`.
     - **规范草案待审 / Draft Spec PRs**: lists `spec_authoring` runs awaiting review or `spec_pr_open` intakes with quick Draft Spec revision feedback (`api.reviseSpecIntake(...)`) and approve/publish.
     - **代码候选待评审 / Code PR Reviews**: lists `implementation` runs in `awaiting_review` with inline diff commenting (`UnifiedDiffViewer`), **"退回修订 (g+1) / Request Changes"** modal (`api.requestRunChanges(...)`), and **"批准并发布 PR/MR / Approve & Publish"**.
6. **Interactive Issues & Topics (`/issues` — `IssuesPage.tsx`)**:
   - Add **"新建需求 / 议题 (New Topic / Issue)"** composer modal calling `api.createTopicIntake(...)` (title, description, profile bugfix/feature, auto-implement toggle) alongside existing Forge issue action trigger.
   - Add inline **Clarification Q&A** form directly on `awaiting_clarification` cards calling `api.clarifyIssueIntake(...)`.
   - Add **Draft Spec Revision** modal on `spec_pr_open` cards calling `api.reviseSpecIntake(...)`.
   - Render a compact **7 Anti-Slop Gates Matrix** badge/strip (Scope Lock, Grounding, Acceptance Criteria, No Raw Secrets, No Spec Slop, Spec Size Budget, Spec Cross-Review) from intake metadata when present.
7. **Interactive OpenSpec Markdown Reader (`/specs` — `SpecsPage.tsx`)**:
   - Inside the Spec Inspection Drawer, query `api.getSpecFiles(activeProjectId, inspectSpec.id)` and display switchable tabs (`proposal.md`, `design.md`, `tasks.md`, etc.) rendering clean readable Spec content, plus a 1-click **"Dispatch This Spec"** button.
8. **Interactive Run Workbench (`/runs/:runId` — `RunWorkbenchPage.tsx`)**:
   - Fully localize all labels, tabs, buttons, and toasts via `useI18n()`, and fix `/fleet` back links to `/runs`.
   - Add a **Generation Switcher (`g1`, `g2`, ..., `gN`)** navigating cleanly between `/runs/:runId/g/:gen`.
   - Upgrade the **Rebase (`g+1`)** modal to fetch `api.getProjectRefs(run.projectId)` and offer a **1-click "Use latest branch HEAD"** button (zero manual 40-char SHA copying!).
   - Wire `UnifiedDiffViewer` with `api.listRunComments` + `api.addRunComment`, and add a **"退回修订 (g+1) / Request Changes"** modal submitting summary + inline comments to `api.requestRunChanges(...)`.
9. **Tests (`apps/web/src/collaboration-workbench.test.ts`)**:
   - Export pure helpers where helpful (e.g. anti-slop gate status normalizer, inbox partitioning helper, comment grouping by `filePath:lineNumber`, collapsed locale badge formatter) and test them thoroughly alongside `en-US`/`zh-CN` parity, `api.ts` collaboration endpoints, and `SettingsLayout` single-backslash `secretRef` regex acceptance of `vault://projects/settings`.

## Acceptance Criteria
1. All 4 primary views (`/inbox`, `/issues`, `/specs`, `/runs/:runId`) support real human-AI collaboration (create topic, answer clarifications inline, inspect full OpenSpec files, comment inline on diffs, request `g+1` changes, 1-click rebase to branch HEAD, switch generations) in both `zh-CN` and `en-US`.
2. Wave 19 visual QA findings (collapsed locale wrap, active locale button styling, `Wire API` select, single-backslash `secretRef` HTML pattern) are resolved cleanly.
3. Verification commands pass cleanly.
