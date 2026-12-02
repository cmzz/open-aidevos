# OpenSpec Change: 047b-web-ui-issue-authoring-decompose-and-auditor

## Why

Strategic Command's full-stack audit of the redesigned 6-domain Fleet Console (`3930acc`) against all 43 self-bootstrapped backend PRs uncovered five concrete UI-to-API gaps that hide completed backend capabilities from operators:

1. **`IssuesPage` omits `enqueueSpecAuthoring: true`**: `apps/web/src/lib/api.ts`'s `triggerIssueAction` posts `{}` to `/issue-intakes/:issueNumber/triage` and `/author-spec`, which only saves the DB row without starting the live 5-node `spec_authoring` DAG!
2. **Missing `1 -> N` Epic Decompose UI & Draft Spec PR link on `IssuesPage`**: Backend already exposes `POST /api/v1/projects/:id/issue-intakes/:issueNumber/decompose` and persists `metadata.specPrUrl` + `metadata.triageReport`, but `IssuesPage` has no button/modal to decompose an Epic into `N` child OpenSpecs and does not render the direct `Draft Spec PR` link or collapsible triage summary.
3. **Missing Independent Spec Auditor checklist & Anti-Laziness violations in `RunWorkbenchPage`**: With `045` (`output.antiLaziness`) and `046` (`output.crossModelReview.criteriaVerdicts` & `antiLazinessChecks`), operators reviewing a Run need a crisp visual checklist of Acceptance Criteria pass/fail verdicts and Anti-Laziness gate findings inside the Gates / Audit panel.
4. **Missing operator `Reap Expired Leases` control on `CapacityPage`**: Backend exposes `POST /api/v1/admin/reap-leases`, which belongs directly in `CapacityPage`'s header toolbar.
5. **Missing declarative SOP Template Validator drawer on `TemplatesPage`**: Backend exposes `POST /api/v1/templates/validate`, allowing platform engineers to validate YAML/JSON SOP contracts safely (strictly read-only validation, zero drag-and-drop canvas!).

## What Changes

1. **API client updates in `apps/web/src/lib/api.ts`**:
   - Update `triggerIssueAction(projectId, issueNumber, action, options?)` to send `{ enqueueSpecAuthoring: options?.enqueueSpecAuthoring ?? true, ...(options?.title ? { title: options.title } : {}) }` by default so clicking `Trigger Triage` or `Author Spec` actually starts the live `spec_authoring` DAG!
   - Add `decomposeIssueIntake(projectId, issueNumber, children: Array<{ title: string; slug?: string }>)` calling `POST /api/v1/projects/${projectId}/issue-intakes/${encodeURIComponent(issueNumber)}/decompose`.
   - Add `reapExpiredLeases()` calling `POST /api/v1/admin/reap-leases`.
   - Add `validateTemplate(definition: Record<string, unknown>)` calling `POST /api/v1/templates/validate`.
2. **`apps/web/src/features/issues/IssuesPage.tsx`**:
   - Show clickable `Draft Spec PR` link when `intake.metadata?.specPrUrl` is present.
   - Show concise triage confidence/classification pill and expandable summary when `intake.metadata?.triageReport` is present.
   - Add `Decompose (1 -> N)` button + modal allowing an operator to enter child spec titles (one per line) and invoke `api.decomposeIssueIntake(...)`, refreshing the intake list with the resulting `1 -> N` child chips.
3. **`apps/web/src/features/cockpit/RunWorkbenchPage.tsx`** (and pure helper module `apps/web/src/auditor-view.ts` for clean unit testing):
   - Extract structured `criteriaVerdicts`, `antiLazinessChecks`, and `antiLaziness.violations` from verification/review evidence payloads.
   - Render an **Independent Spec Auditor Checklist** (`pass`/`fail` badge + criterion + `file:line` evidence) and **Anti-Laziness Gate Violations** (`MISSING_TARGET_PATH` / `MISSING_TEST_DELTA` / `EMPTY_CANDIDATE_DIFF`) cleanly in the Gates / Adversarial Review area.
4. **`apps/web/src/features/governance/CapacityPage.tsx`**:
   - Add a `Reap Expired Leases` button in the header calling `api.reapExpiredLeases()`, showing a toast with reaped lease count and refreshing capacity state.
5. **`apps/web/src/features/governance/TemplatesPage.tsx`**:
   - Add a `Validate Contract` button opening a modal/drawer where an engineer can paste a declarative JSON SOP definition and call `api.validateTemplate(...)` to verify Kahn acyclicity & schema rules (zero drag-and-drop canvas!).
6. **Tests in `apps/web/src/ui-gap-closure.test.ts`**:
   - Verify `createApiClient` sends `{ enqueueSpecAuthoring: true }` on `triggerIssueAction`, posts to `/decompose`, `/admin/reap-leases`, and `/templates/validate`.
   - Verify `auditor-view.ts` extracts `criteriaVerdicts`, `antiLazinessChecks`, and `antiLaziness.violations` cleanly (including empty/malformed payloads safely).

## Acceptance Criteria

1. `triggerIssueAction` sends `enqueueSpecAuthoring: true` by default; `IssuesPage` exposes `Draft Spec PR` links, triage summary badges, and `Decompose (1 -> N)` modal wired to `/decompose`.
2. `RunWorkbenchPage` renders Independent Spec Auditor `criteriaVerdicts` + `antiLazinessChecks` and deterministic `antiLaziness` violations.
3. `CapacityPage` includes a `Reap Expired Leases` control wired to `/api/v1/admin/reap-leases`, and `TemplatesPage` includes declarative JSON contract validation wired to `/api/v1/templates/validate` (zero commercialization, zero drag-and-drop canvas).
4. `pnpm build`, `pnpm typecheck`, and `pnpm --filter @aidevos-open/web test` pass cleanly.

## Target Paths

- `apps/web/src/lib/api.ts`
- `apps/web/src/auditor-view.ts`
- `apps/web/src/features/issues/IssuesPage.tsx`
- `apps/web/src/features/cockpit/RunWorkbenchPage.tsx`
- `apps/web/src/features/governance/CapacityPage.tsx`
- `apps/web/src/features/governance/TemplatesPage.tsx`
- `apps/web/src/ui-gap-closure.test.ts`

## Verification Commands

- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/web test`
