# Change 067b: Web Review Workbench, Auth Shell, and Routing Presets Polish

## Context & Problem Statement
Although `066b` unified `ProductsPage`, `DefectsWorkbench`, and `PlansPage` onto the authenticated `createApiClient`, several core Web Console surfaces still have functional and UX gaps that hinder external adoption under `local` and `oidc` auth modes:

1. **Auth Sign-Out & Repo Switcher UX (`AppShell.tsx`)**:
   - The account dropdown currently only renders the "Sign out" item when `accountAuthMode === 'oidc'`, hiding sign-out in `AUTH_MODE=local` sessions, and labels non-OIDC modes as `Dev Auth` even when `accountAuthMode === 'local'`.
   - The repository switcher is hidden on `/inbox`, even though the `Clarifications` and `Draft Specs` tabs are scoped to `activeProjectId`.
2. **Remaining Raw `fetch()` Calls (`CommandPalette.tsx`, `ReviewQueuePage.tsx`, `PrototypeHostPage.tsx`)**:
   - `CommandPalette.tsx` fetches `/api/v1/requirements` directly without auth headers.
   - `ReviewQueuePage.tsx` uses four raw `fetch()` calls (`/api/v1/inbox/triage`, `/dispatch-bugfix`, `/confirm`, `PATCH /defects/:id`) instead of `api.*`, breaking Bearer/PAT auth.
   - `PrototypeHostPage.tsx` uses a raw `fetch()` to `/api/v1/requirements/:slug` instead of `api.getRequirement()`.
3. **Phantom Keyboard Shortcuts (`KeyboardShortcutsModal.tsx`)**:
   - Lists `[` (Toggle Sidebar) and Products `J`/`K` + `1–4` shortcuts that do not exist in the current top-bar shell or `ProductsPage`, while omitting the actual implemented Inbox Triage shortcuts (`J`/`K`, `A`, `X`).
4. **Code Review Verification Summary & Run Control Completeness (`ReviewQueuePage.tsx`, `RunWorkbenchPage.tsx`)**:
   - `ReviewQueuePage.tsx` Code Reviews pane shows the diff and Approve/Request Changes buttons, but gives no at-a-glance indicator of verification/attestation pass status or `head_sha`/`diff_sha` bindings.
   - `RunWorkbenchPage.tsx` already imports `api.controlRun` (via `api`) and `handleDecision(false)`, yet exposes no buttons for `Cancel` (when `queued`/`running`), `Retry` (when `failed`/`cancelled`), `Reconcile Publish` (when `publishing`/`approved`), or formal `Reject` (when `awaiting_review`).
5. **Routing Presets & Frozen Guard on `SpecsPage.tsx`**:
   - Saved `routingPresets` configured in Settings (`api.getOrgSettings()`) are never selectable when dispatching specs, and `dispatch-payload.ts` / `api.dispatchBatch` do not forward `gatewayRoute`, `wireApi`, or `reviewerGatewayRoute`.
   - The Spec Inspector Drawer's "Dispatch This Spec" button is clickable even when `inspectSpec.state !== 'frozen'`, producing avoidable server errors.

## Proposed Changes
1. **Typed API & Payload Extensions (`apps/web/src/lib/types.ts`, `apps/web/src/lib/api.ts`, `apps/web/src/features/specs/dispatch-payload.ts`)**:
   - Add `InboxTriageItem` and `InboxTriageResponse` to `apps/web/src/lib/types.ts` and `api.listInboxTriage()` to `apps/web/src/lib/api.ts`.
   - Extend `BatchDispatchPayloadInput`, `BatchDispatchPayload`, `buildBatchDispatchPayload`, and `api.dispatchBatch` to optionally forward `gatewayRoute`, `wireApi`, and `reviewerGatewayRoute` alongside `backendOverride`, `modelOverride`, and `reviewerModel`.
2. **Shell Auth, Repo Context & Accurate Shortcuts (`AppShell.tsx`, `CommandPalette.tsx`, `KeyboardShortcutsModal.tsx`)**:
   - Show the accurate auth mode badge (`OIDC` / `Local Auth` / `Dev Auth`, bilingual) and render the Sign Out button whenever `accountAuthMode === 'oidc' || accountAuthMode === 'local'`.
   - Include `/inbox` and `/reviews` in `showRepoSwitcher` so operators can switch repositories while triaging clarifications and draft specs.
   - Replace `CommandPalette.tsx`'s raw `fetch('/api/v1/requirements')` with `api.listRequirements()` from `useWorkspace()`.
   - Update `KeyboardShortcutsModal.tsx` to remove unimplemented `[` and Products shortcuts and accurately list implemented Global (`⌘K`, `?`), Navigation (`G I/P/L/S/R/,`), and Inbox Triage (`J`/`K`, `A`, `X`) shortcuts.
3. **Unified Authenticated Inbox & Review Context (`ReviewQueuePage.tsx`, `PrototypeHostPage.tsx`)**:
   - Migrate all 4 raw `fetch()` calls in `ReviewQueuePage.tsx` to `api.listInboxTriage()`, `api.dispatchDefectBugfix()`, `api.confirmRequirementSnapshot()`, and `api.updateRequirementDefect()`.
   - Render a compact attestation & verification status bar (`headSha`/`diffSha` short badges + verification pass count + attestation seal indicator) above `UnifiedDiffViewer` in the Code Reviews pane.
   - Migrate `PrototypeHostPage.tsx` from raw `fetch()` to `api.getRequirement(slug, requestedSnapshotId || undefined)` via `useWorkspace()`.
4. **Full Run Lifecycle Controls (`RunWorkbenchPage.tsx`)**:
   - Add `handleControl(action: 'cancel' | 'retry' | 'reconcile-publish')` calling `api.controlRun(run.id, action)` and invalidating `['runs']` + `['evidence', run.id]`.
   - Render contextual header action buttons:
     - `Cancel` when `run.state === 'queued' || run.state === 'running'`
     - `Retry` when `run.state === 'failed' || run.state === 'cancelled'`
     - `Reconcile Publish` when `run.state === 'publishing' || run.state === 'approved'`
     - `Reject` (calling `handleDecision(false)`, distinct from `Request Changes`) when `run.state === 'awaiting_review' && Boolean(run.headSha) && Boolean(run.diffSha)`
5. **Routing Presets & Frozen Dispatch Guard (`SpecsPage.tsx`)**:
   - Query `api.getOrgSettings()` (`['org-settings']`) and `api.getRuntimeCapabilities()` (`['runtime-capabilities']`) in `SpecsPage.tsx`.
   - Add a `Routing Preset` `<Select>` in the floating batch dispatch bar that populates `backendOverride`, `modelOverride`, `reviewerModelOverride`, `gatewayRoute`, and `wireApi` when a saved preset is selected, and populate backend choices dynamically from `runtime-capabilities` (falling back to the default backend list).
   - Disable the Spec Inspector Drawer's "Dispatch This Spec" button when `inspectSpec.state !== 'frozen'`, with a clear tooltip/title explaining only frozen specs can be dispatched.
6. **Tests (`apps/web/src/ui-gap-closure.test.ts`)**:
   - Add unit tests verifying `buildBatchDispatchPayload` forwards `gatewayRoute`, `wireApi`, and `reviewerGatewayRoute`, `createApiClient.dispatchBatch` sends them to `POST /api/v1/batches`, and `createApiClient.listInboxTriage` calls `GET /api/v1/inbox/triage` with auth headers.

## Target Paths
- `apps/web/src/lib/types.ts`
- `apps/web/src/lib/api.ts`
- `apps/web/src/components/shell/AppShell.tsx`
- `apps/web/src/components/shell/CommandPalette.tsx`
- `apps/web/src/components/shell/KeyboardShortcutsModal.tsx`
- `apps/web/src/features/reviews/ReviewQueuePage.tsx`
- `apps/web/src/features/cockpit/RunWorkbenchPage.tsx`
- `apps/web/src/features/specs/dispatch-payload.ts`
- `apps/web/src/features/specs/SpecsPage.tsx`
- `apps/web/src/features/products/PrototypeHostPage.tsx`
- `apps/web/src/ui-gap-closure.test.ts`

## Verification
- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/web test`

## Acceptance Criteria
- [ ] `AppShell.tsx` renders Sign Out for both `oidc` and `local` auth modes, displays accurate bilingual labels (`OIDC` / `Local Auth` / `Dev Auth`), and shows the repository switcher on `/inbox` and `/reviews`.
- [ ] `CommandPalette.tsx`, `ReviewQueuePage.tsx`, and `PrototypeHostPage.tsx` contain zero raw `fetch()` calls and perform all API calls via `createApiClient` (`useWorkspace().api`).
- [ ] `KeyboardShortcutsModal.tsx` removes unimplemented `[` and Products shortcuts and documents actual Inbox Triage shortcuts (`J`/`K`, `A`, `X`).
- [ ] `ReviewQueuePage.tsx` Code Reviews pane renders verification/attestation status summary and `headSha`/`diffSha` badges alongside the diff viewer.
- [ ] `RunWorkbenchPage.tsx` exposes working `Cancel`, `Retry`, `Reconcile Publish`, and formal `Reject` buttons gated to their valid run states and exact-SHA bindings.
- [ ] `SpecsPage.tsx` allows choosing a saved org `routingPreset` (populating backend, model, reviewerModel, `gatewayRoute`, and `wireApi`), forwards those fields via `buildBatchDispatchPayload` and `api.dispatchBatch`, and disables the Drawer's "Dispatch This Spec" button unless `inspectSpec.state === 'frozen'`.
- [ ] `apps/web/src/ui-gap-closure.test.ts` tests `buildBatchDispatchPayload`, `api.dispatchBatch`, and `api.listInboxTriage`, and `pnpm build && pnpm typecheck && pnpm --filter @aidevos-open/web test` pass cleanly.

## Security & Architecture Invariants
- Zero raw `fetch()` calls remain in `CommandPalette.tsx`, `ReviewQueuePage.tsx`, or `PrototypeHostPage.tsx`; every request flows through `createApiClient` with consistent credentials, Bearer/PAT headers, and 401 handling.
- Fail-closed approval/rejection invariants in `RunWorkbenchPage.tsx` (`expectedGeneration`, `expectedHeadSha`, `expectedDiffSha`, self-initiator guard under OIDC) remain strictly intact.
- Routing presets only transmit non-secret route identifiers (`gatewayRoute`, `wireApi`, `agentBackend`, `agentModel`, `reviewerModel`); no raw API keys are ever stored or sent.
