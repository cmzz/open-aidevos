# Proposal: Fleet Console Screen 1 Issue Pipeline Tab, Screen 3 `SPEC`/`IMPL` Badges & Screen 4 Investigation Report (Wave 7C-4)

## Why
With `issue_intakes` and Control Plane Issue Intake endpoints landing (`029a`, `030c1`), operators need live visibility into the upstream `Issue -> Investigation -> Draft Spec PR -> Impl` pipeline right inside the existing 4-Screen Fleet Console without adding a 5th screen.

## What Changes
- **Formatting & Display Helpers (`apps/web/src/issue-pipeline.ts`, `apps/web/src/issue-pipeline.test.ts`)**:
  - Export `formatIntakePhaseLabel(phase: string): string`, `badgeClassForIntakePhase(phase: string): string`, `formatRunKindBadge(runKind?: string): 'SPEC' | 'IMPL'`, and `extractInvestigationSummary(evidence: readonly EvidenceItem[]): InvestigationSummary | null` (safely extracting classification, confidence, citations, and questions from investigation log evidence if present).
  - Add thorough Vitest unit tests in `apps/web/src/issue-pipeline.test.ts`.
- **Screen 1 (`Spec Intake` — "Issue Pipeline" sub-tab in `apps/web/src/App.tsx` & `apps/web/src/styles.css`)**:
  - Keep **strictly 4 top-level screens** (`1. Spec Intake`, `2. Batch Dispatch`, `3. Fleet Tower`, `4. PR Evidence Cockpit`).
  - Inside Screen 1, add a clean sub-tab switcher (`OpenSpecs` | `Issue Pipeline (N)`).
  - In the `Issue Pipeline` sub-tab, fetch `GET /api/v1/projects/:id/issue-intakes` (gracefully handling 404/empty list), render each intake row with `#issueNumber`, `title`, `reservedChangeKey`, `profile` badge (`BUGFIX` / `FEATURE`), `phase` badge, `auto_impl` pill when enabled, Forge Issue URL link, and manual operator action buttons (`Trigger Triage`, `Author Spec`) calling `POST /api/v1/projects/:id/issue-intakes/:issueNumber/triage` and `/author-spec` (plus a quick manual issue-number trigger form!).
- **Screen 3 (`Fleet Tower`)**:
  - Display a crisp `SPEC` or `IMPL` badge (via `formatRunKindBadge(run.runKind)`) on every run card in Screen 3.
- **Screen 4 (`PR Evidence Cockpit`)**:
  - Add a collapsible `<details>` **Investigation Report** panel when `extractInvestigationSummary(evidenceView.evidence)` returns grounded triage data (classification, confidence, citations, and clarifying questions).

## Target Paths
- `apps/web/src/issue-pipeline.ts`
- `apps/web/src/issue-pipeline.test.ts`
- `apps/web/src/App.tsx`
- `apps/web/src/styles.css`

## Acceptance Criteria
- Fleet Console strictly preserves 4 top-level screens while adding Screen 1 `Issue Pipeline` sub-tab, Screen 3 `SPEC`/`IMPL` run badges, and Screen 4 collapsible `Investigation Report` panel.
- All unit tests in `apps/web` pass (`vitest run`) and `vite build` + `tsc --noEmit` succeed cleanly.

## Verification Commands
- `pnpm --filter @aidevos-open/contracts build`
- `pnpm --filter @aidevos-open/web build`
- `pnpm --filter @aidevos-open/web typecheck`
- `pnpm --filter @aidevos-open/web test`
