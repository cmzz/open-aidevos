# Change 075d: Web Generation Fence, AuthGate Feedback, Public Model Catalog, i18n, Race Fixes & Onboarding Docs

## Context & Problem Statement
Dual-engine Carbon Review of `v0.3.0` (`d711e14..ad569ec`) identified high-impact frontend trust, authentication UX, model catalog leakage, race condition, i18n, and external onboarding drift issues:
1. **Historical Generation Approval Hazard (`apps/web/src/features/cockpit/RunWorkbenchPage.tsx`, `apps/web/src/lib/types.ts`)**: `GET /api/v1/runs/:id/evidence?generation=1` returns the latest `run` together with `selectedGeneration: 1` and `g1`'s evidence/diff, but `RunWorkbenchPage` ignores `selectedGeneration` and keeps Approve/Reject enabled — allowing a reviewer reading `g1`'s diff to inadvertently submit `g2`'s `(generation, headSha, diffSha)`.
2. **Private/Internal Model Strings Leaked (`apps/control-plane/src/settings-routes.ts`, `apps/web/src/features/settings/SettingsLayout.tsx`, `apps/web/src/lib/locales/*.ts`)**: Internal vendor strings (`1zheai/mimo-v2.6-pro`, `1zheai/mimo-v2.6-flash`, `auto/gpt-6.1-sol`, `auto/gpt-5.6-sol`, `zhipu/glm-4.5`) remain exposed in Runtime Capabilities API, Settings quick-picks, and `/specs` dispatch placeholders. Additionally, `PUT /api/v1/capacity/policy` (`settings-routes.ts:1166`) inserts a flat policy JSON object on first insert while `resolveDailyTokenBudget` reads the nested `engineeringCapacityPolicy` field.
3. **AuthGate & Production OIDC Display Bugs (`apps/web/src/components/shell/AuthGate.tsx`, `apps/web/src/components/shell/AppShell.tsx`, `apps/web/src/lib/auth.tsx`)**: `MemoryTokenForm` calls `refreshAuth()`, which swallows errors and toggles global `loading = true`, unmounting `<AuthGate>` and erasing user input with zero error message; `AppShell` falls back to literal `'dev-operator@local'` even outside `dev` mode; `auth.tsx` contains the last raw `fetch('/healthz')` outside `api.ts`.
4. **Race Conditions, Partial-Error Swallowing, i18n Mixes & Dead Code (`ProductsPage.tsx`, `PlansPage.tsx`, `RunWorkbenchPage.tsx`, `KeyboardShortcutsModal.tsx`, `SpecsPage.tsx`, `SettingsModal.tsx`, `workspace.tsx`)**:
   - Switching products in `ProductsPage` while topology loads allows Save to overwrite the newly selected product with the previous product's draft edges.
   - `PlansPage` displays unconditional success toasts even when create/advance returns item-level `errors`, shows mixed-language `{advancing ? '处理中…' : 'Advance / Reconcile Wave'}`, and renders `Delivery Plans (0)` / empty list instead of a Not Found state on 404 `/plans/:planId`.
   - `RunWorkbenchPage` has hardcoded English buttons (`Cancel`, `Retry`, `Reconcile Publish`, `Reject`) and hardcoded Chinese bar (`溯源契约`, `代码库规范 →`, `跨仓交付计划 →`).
   - `KeyboardShortcutsModal.tsx` mislabels `J / K` as Requirement navigation instead of Triage Item navigation.
   - `SettingsModal.tsx` (346 lines) and `WorkspaceContext`'s `settingsOpen`/`settingsTab` are unused dead code.
   - Minor type/API mismatches: `AuthMeResponse.authMethod` omits `'pat' | 'oidc' | 'dev'`, `CapacitySnapshot` omits `dailyTokensUsed`, and `requestJson` ignores `record.code`.
5. **External Onboarding Docs & Env Alignment (`README.md`, `docs/architecture.md`, `docs/quickstart.md`, `.env.example`, `apps/control-plane/src/requirement-routes.ts`, `apps/web/src/features/products/SkillGuidePanel.tsx`)**: Docs still refer to `v0.2.0`, 31 tables / 8 migrations (or 13 tables in quickstart), `.env.example` lacks `DEFAULT_AGENT_BACKEND`/`DEFAULT_AGENT_MODEL`, `requirement-routes.ts` reads `LLM_GATEWAY_URL` instead of falling back to `LLM_GATEWAY_ENDPOINT`, and `SkillGuidePanel.tsx` defaults to port `14100` instead of `4100`.

## Proposed Changes
1. **Historical Generation Fence (`apps/web/src/lib/types.ts`, `apps/web/src/features/cockpit/RunWorkbenchPage.tsx`)**:
   - Add `selectedGeneration?: number` to `EvidenceResponse`, expand `AuthMeResponse.authMethod` to `'session' | 'bearer' | 'pat' | 'oidc' | 'dev'`, and add `dailyTokensUsed?: number` to `CapacitySnapshot`.
   - Compute `viewedGeneration = evidenceView.selectedGeneration ?? run.generation` and `isHistoricalGeneration = viewedGeneration !== run.generation` in `RunWorkbenchPage.tsx`.
   - Highlight the `viewedGeneration` pill, pass `stale={isStale || isHistoricalGeneration}` to `<GenerationBadge>`, render a localized read-only historical generation banner, and disable/block Approve, Reject, Request Changes, and inline commenting whenever `isHistoricalGeneration` is true.
2. **Public Model Catalog, Capacity Policy Nesting Fix & Docs Guard (`apps/control-plane/src/settings-routes.ts`, `apps/control-plane/src/settings-routes.test.ts`, `apps/web/src/features/settings/SettingsLayout.tsx`, `apps/web/src/lib/locales/*.ts`, `packages/openspec/src/docs-guard.test.ts`)**:
   - Replace `auto/gpt-*`, `1zheai/*`, and `zhipu/*` defaults/quick-picks/placeholders with standard public upstream models (`gpt-5-codex`, `gpt-5`, `claude-sonnet-4-5`, `claude-opus-4-5`, `claude-haiku-4-5`) in `settings-routes.ts`, `SettingsLayout.tsx`, `zh-CN.ts`, and `en-US.ts`.
   - Fix `PUT /api/v1/capacity/policy` in `settings-routes.ts` so the initial `INSERT INTO org_settings` writes `{ engineeringCapacityPolicy: policy }` (matching the `ON CONFLICT` `jsonb_set` shape and `GET` reads), while keeping reads backwards-compatible with any existing flat rows.
   - Extend `packages/openspec/src/docs-guard.test.ts` to assert that non-test source files in `apps/control-plane/src/` and `apps/web/src/` contain zero `1zheai/` or `auto/gpt-` references.
3. **AuthGate Token Verification, AppShell Production Display & API Client (`apps/web/src/lib/api.ts`, `apps/web/src/lib/auth.tsx`, `apps/web/src/components/shell/AuthGate.tsx`, `apps/web/src/components/shell/AppShell.tsx`)**:
   - Add `getHealth()` to `createApiClient` in `api.ts` (replacing the raw `fetch('/healthz')` in `auth.tsx`) and prefer `typeof record.code === 'string' ? record.code : ...` when constructing `ApiError.code`.
   - Add `loginWithBearerToken(token: string)` to `AuthProvider` that validates `api.getAuthMe()` with the candidate token before updating global `loading`, throwing on 401/unverified identity and clearing the token on failure so `MemoryTokenForm` stays mounted and renders `t('auth.invalidToken')`.
   - In `AppShell.tsx`, never display `'dev-operator@local'` when `accountAuthMode !== 'dev'`; fall back to `user?.email ?? auth?.subject ?? ''`.
4. **Products Topology Race Fix, Plans Partial-Error & 404 UX, Bilingual i18n & Dead Code Removal (`ProductsPage.tsx`, `PlansPage.tsx`, `RunWorkbenchPage.tsx`, `KeyboardShortcutsModal.tsx`, `SpecsPage.tsx`, `SkillGuidePanel.tsx`, `workspace.tsx`, remove `SettingsModal.tsx`)**:
   - In `ProductsPage.tsx`, track `loadedTopologyProductId` and request sequence counter so stale topology responses are discarded on rapid product switch, and disable Save until `loadedTopologyProductId === selectedProductId`.
   - In `PlansPage.tsx`, inspect `result.errors` on plan creation and wave advancement to surface item-level error details instead of unconditional success toasts; add a dedicated Not Found card when `/plans/:planId` returns 404; replace all hardcoded Chinese/English mixes (including `'处理中…' : 'Advance / Reconcile Wave'`) with consistent bilingual copy via `t(...)`/locale.
   - Localize all 11 hardcoded strings in `RunWorkbenchPage.tsx` (`Cancel`, `Retry`, `Reconcile Publish`, `Reject`, `溯源契约`, `代码库规范 →`, `跨仓交付计划 →`, etc.), fix `KeyboardShortcutsModal.tsx` `J/K` label to Triage Item (`分诊列表向下 / 向上切换` / `Next / Previous Triage Item`), localize `SpecsPage.tsx` frozen-only tooltip & placeholder, and change `SkillGuidePanel.tsx` fallback URL port to `4100`.
   - Delete dead `apps/web/src/components/shell/SettingsModal.tsx` and remove unused `settingsOpen`/`setSettingsOpen`/`settingsTab` from `apps/web/src/lib/workspace.tsx`.
5. **Onboarding Docs & Env Var Parity (`README.md`, `docs/architecture.md`, `docs/quickstart.md`, `.env.example`, `apps/control-plane/src/requirement-routes.ts`)**:
   - Update `README.md`, `docs/architecture.md`, and `docs/quickstart.md` to reflect `v0.3.0` and the 32-table / 9-migration (`0001`–`0009`) PostgreSQL schema.
   - Document `DEFAULT_AGENT_BACKEND` and `DEFAULT_AGENT_MODEL` in `.env.example`.
   - Update `apps/control-plane/src/requirement-routes.ts` to read `process.env.LLM_GATEWAY_URL ?? process.env.LLM_GATEWAY_ENDPOINT`.

## Target Paths
- `apps/control-plane/src/settings-routes.ts`
- `apps/control-plane/src/settings-routes.test.ts`
- `apps/control-plane/src/requirement-routes.ts`
- `apps/web/src/lib/types.ts`
- `apps/web/src/lib/api.ts`
- `apps/web/src/lib/auth.tsx`
- `apps/web/src/lib/workspace.tsx`
- `apps/web/src/lib/locales/zh-CN.ts`
- `apps/web/src/lib/locales/en-US.ts`
- `apps/web/src/components/shell/AppShell.tsx`
- `apps/web/src/components/shell/AuthGate.tsx`
- `apps/web/src/components/shell/KeyboardShortcutsModal.tsx`
- `apps/web/src/components/shell/SettingsModal.tsx`
- `apps/web/src/features/cockpit/RunWorkbenchPage.tsx`
- `apps/web/src/features/plans/PlansPage.tsx`
- `apps/web/src/features/products/ProductsPage.tsx`
- `apps/web/src/features/products/SkillGuidePanel.tsx`
- `apps/web/src/features/specs/SpecsPage.tsx`
- `apps/web/src/features/settings/SettingsLayout.tsx`
- `packages/openspec/src/docs-guard.test.ts`
- `README.md`
- `docs/architecture.md`
- `docs/quickstart.md`
- `.env.example`

## Verification
- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/openspec test`
- `pnpm --filter @aidevos-open/control-plane test`

## Acceptance Criteria
- [ ] Viewing a historical generation (`/runs/:runId/g/1` when latest is `g2`) highlights `selectedGeneration`, shows a read-only banner, and disables Approve/Reject/Request Changes/inline commenting.
- [ ] `MemoryTokenForm` verifies tokens via `loginWithBearerToken()` without unmounting `<AuthGate>`, displaying invalid-token errors cleanly; `AppShell` never renders `dev-operator@local` outside `dev` mode.
- [ ] Zero `1zheai/` or `auto/gpt-` strings exist in `apps/control-plane/src/` or `apps/web/src/` (enforced by `packages/openspec/src/docs-guard.test.ts`), and `PUT /api/v1/capacity/policy` writes nested `engineeringCapacityPolicy` consistently on initial insert and update.
- [ ] `ProductsPage` prevents saving stale topology drafts across product switches; `PlansPage` reports partial-dispatch `errors`, handles 404 `/plans/:planId`, and has clean bilingual copy; `RunWorkbenchPage` and `KeyboardShortcutsModal` have accurate bilingual copy; dead `SettingsModal.tsx` is removed.
- [ ] `README.md`, `docs/architecture.md`, `docs/quickstart.md`, and `.env.example` reflect `v0.3.0`, 32 tables / 9 migrations, and `DEFAULT_AGENT_BACKEND`/`DEFAULT_AGENT_MODEL`.
- [ ] `pnpm build`, `pnpm typecheck`, `pnpm --filter @aidevos-open/openspec test`, and `pnpm --filter @aidevos-open/control-plane test` all pass cleanly.

## Security & Architecture Invariants
- Zero commercialization and fail-closed exact-SHA human approval invariants strengthened by fencing UI decision controls strictly to the displayed `selectedGeneration === run.generation`.
- Production auth posture strengthened: zero `dev-operator@local` fallback outside `AUTH_MODE=dev`, and zero private internal vendor model defaults leaked into open-source runtime or UI bundles.
