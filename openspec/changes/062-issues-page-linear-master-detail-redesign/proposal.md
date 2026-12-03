# Proposal: 062-issues-page-linear-master-detail-redesign

## Summary
Redesign `/issues` (`apps/web/src/features/issues/IssuesPage.tsx`) from a cluttered wall of nested gray boxes, duplicate badges, permanently-expanded textareas, and 4 vertically-floating buttons per row into a calm, high-density, Linear-grade **Master-Detail Issue Workbench**:
- Add phase filter tabs (`All` / `Needs Clarification` / `Triage & Spec` / `Spec PR Open` / `Landed`) and a live search bar.
- Make every list row a crisp, scannable 2-line clickable row with **zero nested boxes**, **zero duplicate investigation tags**, **compact `X/7` gate summary**, and **1 contextual primary action button** matching the intake phase (no 4-button row clutter).
- Move full details and secondary actions (issue body, full Investigation/Triage Report with grounded citations, readable 2-column 7 Anti-Slop Gates checklist, inline Clarification Q&A composer, Draft Spec revision, `1 -> N` Epic decomposition, and Triage / Author Spec triggers) into a spacious Slide-over Detail Drawer (`Drawer`, `width="lg"`).

## Target Paths
- `apps/web/src/lib/locales/en-US.ts`
- `apps/web/src/lib/locales/zh-CN.ts`
- `apps/web/src/features/issues/IssuesPage.tsx`
- `apps/web/src/issues-redesign.test.ts`

## Design & Requirements
1. **Bilingual Copy (`en-US.ts` & `zh-CN.ts`)**:
   - Add 100% paired bilingual keys for phase filter tabs (`all`, `needsClarification`, `inProgress`, `specPrOpen`, `landed`), search placeholder, compact gate progress (`{{passed}}/{{total}}`), contextual primary action labels (`Answer clarification`, `Review spec PR`, `Inspect`), Detail Drawer section headings (`Overview`, `Requirements`, `Workflow actions`), and localized Epic decomposition validation errors (replacing the two leftover hardcoded English toast strings in `IssuesPage.tsx`).
2. **Clean Master-Detail Layout (`apps/web/src/features/issues/IssuesPage.tsx`)**:
   - **Preserve existing exports**: Keep `ANTI_SLOP_GATES`, `normalizeAntiSlopGates`, `AntiSlopGateState`, and `AntiSlopGateStatus` exported with identical behavior so existing tests stay 100% green.
   - **Export pure UI logic helpers** for unit testing:
     - `type IssueFilterTab = 'all' | 'clarification' | 'inProgress' | 'specPrOpen' | 'landed'`
     - `filterIssueIntakes(intakes, tab, query)`: filters by phase bucket and case-insensitive substring match across `issueNumber`, `title`, and `reservedChangeKey`.
     - `summarizeGateStates(gates)`: returns `{ passed, failed, pending, total }` (`total = 7`).
     - `resolvePrimaryIssueAction(intake)`: returns `'clarify' | 'open_spec_pr' | 'author_spec' | 'inspect'` based on `intake.phase` and `metadata.specPrUrl`.
   - **Filter & Search Bar**: Render pill tabs with live counts per bucket + search input (`Input`) right above the list card.
   - **Compact 2-Line Scannable List Rows**:
     - Entire row is clickable (`onClick` opens the Detail Drawer for that intake; interactive buttons stop propagation cleanly).
     - **Line 1**: `#<issueNumber>` (mono muted) + bold readable title (`14px`) + single Phase status `Badge` (`dot`) + optional `autoImplRequested` badge.
     - **Line 2** (`12px` calm metadata row separated by `·`, zero heavy nested boxes): subtle mono `reservedChangeKey` + profile label (`Bugfix`/`Feature`) + source (`FORGE`/`JIRA`/`LINEAR`) + single compact triage classification (`bug · HIGH`, only when triaged) + compact gate summary (`门禁 0/7` or `7/7`, green when all pass, red if any fail, muted otherwise) + decomposed count if > 0.
     - **Right side (strictly 1 contextual button + chevron)**:
       - `clarify` (`awaiting_clarification`): primary button (`Answer clarification`) that opens the Detail Drawer directly scrolled/focused on the Clarification Q&A section.
       - `open_spec_pr` (`spec_pr_open` with `specPrUrl`): secondary button (`View spec PR`) + clicking row opens Detail Drawer.
       - `author_spec` (`triage_queued` / `investigating` / `spec_authoring` / `superseding`): secondary button (`Author OpenSpec PR`).
       - `inspect` (all other phases): ghost button (`Inspect`).
       - Never render 4 competing buttons, never render collapsible `<details>`, never render the 7-pill box, and never render an open `<Textarea>` inside list rows!
   - **Spacious Slide-over Detail Drawer (`Drawer`, `width="lg"`)**:
     - Shows full `#<issueNumber>` + title + Phase/Source/Profile badges + external links (`Open upstream issue`, `View spec PR`) + `reservedChangeKey`.
     - When `phase === 'awaiting_clarification'`, prominently places the **Clarification Q&A** card at the top showing clarifying questions and the inline textarea + submit button.
     - Displays `metadata.body` (when present) in a clean Requirements section.
     - Displays the **Investigation Report** card (classification, confidence, summary, grounded codebase citations) cleanly when present — zero duplication.
     - Displays the **7 Anti-Slop Gates** as a readable 2-column grid (`12.5px` labels + clear pass/fail/pending status badges).
     - Displays decomposed child change keys (if any).
     - Places all secondary & workflow actions (`Trigger Triage`, `1 -> N Decompose`, `Revise Spec` when `spec_pr_open`, `Generate OpenSpec PR`) neatly inside a dedicated **Workflow Actions** bar in the drawer.
   - Keep existing `New Topic / Issue`, `Trigger Upstream Action`, `Revise Spec`, and `1 -> N Decompose` modals working cleanly.
3. **Tests (`apps/web/src/issues-redesign.test.ts`)**:
   - Test `filterIssueIntakes` across all 5 phase tabs + search query matching (`issueNumber`, `title`, `reservedChangeKey`).
   - Test `summarizeGateStates` (all pending, mixed pass/fail, all 7 passed).
   - Test `resolvePrimaryIssueAction` across every intake phase (`awaiting_clarification`, `spec_pr_open` with/without URL, `triage_queued`, `spec_merged`, `closed`).
   - Verify `en-US` and `zh-CN` remain 100% key-paired and `IssuesPage.tsx` uses `<Drawer` and contains no hardcoded English decomposition toast messages.

## Acceptance Criteria
1. `/issues` renders clean 2-line scannable rows with phase filter tabs, search, compact `X/7` gate counts, and a single contextual action per row, moving all deep inspection & multi-action controls into a spacious Slide-over Detail Drawer.
2. Every interactive workflow (Create Topic, Trigger Triage, Author Spec PR, Inline Clarification Q&A, Revise Spec, 1->N Decompose) remains 100% functional in both `zh-CN` and `en-US`.
3. Verification commands pass cleanly.
