# Proposal: 057b-unified-settings-hub-live-crud-and-auth-polish

## Summary
Wire all remaining System Settings Hub tabs (`/settings/general`, `/settings/repos`, `/settings/integrations`, `/settings/models`, `/settings/templates`, `/settings/capacity`) in `apps/web` to the live `057a` Control Plane CRUD APIs so humans can manage projects, test connections, configure Jira/Linear issue trackers, manage multi-model routing presets, edit engineering concurrency policies, release stuck locks, and create/toggle workflow templates directly from the UI — and fix `apps/web/src/lib/auth.tsx` so `local`/`oidc` sessions derive authentication strictly from the verified `/api/v1/auth/me` response.

## Target Paths
- `apps/web/src/lib/auth.tsx`
- `apps/web/src/lib/types.ts`
- `apps/web/src/lib/api.ts`
- `apps/web/src/lib/locales/en-US.ts`
- `apps/web/src/lib/locales/zh-CN.ts`
- `apps/web/src/features/settings/SettingsLayout.tsx`
- `apps/web/src/features/governance/CapacityPage.tsx`
- `apps/web/src/features/governance/TemplatesPage.tsx`
- `apps/web/src/settings-hub.test.ts`

## Security & Architecture Guardrails
1. **Zero Commercialization**: Capacity policy controls strictly manage engineering concurrency guardrails (`maxConcurrentRuns`, `maxConcurrentTasks`, `maxReworkLoops`, `sandboxTimeoutSec`, `dailyTokenBudget`). Zero billing, pricing, or subscription UI.
2. **Zero-Secret UI**: Model routing presets and tracker connection forms never accept raw API keys; tracker forms guide users to `env://`, `vault://`, or `kms://` secret references only.
3. **Fail-Closed Auth**: `isVerifiedMeAuthenticated(authMode, meResponse)` MUST return `false` in `local` and `oidc` modes whenever `/api/v1/auth/me` fails or lacks a real non-`unauthenticated` identity, and MUST NOT require the public `/api/v1/auth/status` route to report `authenticated: true`.

## Design & Requirements
1. **`apps/web/src/lib/auth.tsx`**:
   - Export pure helper `isVerifiedMeAuthenticated(authMode, meResponse)` returning `true` when `meResponse?.identity?.subject` is a real non-empty subject other than `'unauthenticated'` (while keeping `authMode === 'dev'` working as before).
   - Use `isVerifiedMeAuthenticated` in `refreshAuth` so authenticated `AUTH_MODE=local` cookie sessions and `AUTH_MODE=oidc` bearer sessions enter the console cleanly without looping back to `AuthGate`.
2. **`apps/web/src/lib/types.ts` & `apps/web/src/lib/api.ts`**:
   - Add typed interfaces: `RoutingPreset`, `OrgSettingsDocument`, `UpdateProjectInput`, `ProjectConnectionTestResult`, `ProjectRefsSnapshot`, `TrackerConnection`, `CreateTrackerConnectionInput`, `UpdateTrackerConnectionInput`, `UpdateCapacityPolicyInput`.
   - Add `createApiClient` methods: `getOrgSettings`, `updateOrgSettings`, `updateProject`, `deleteProject`, `testProjectConnection`, `getProjectRefs`, `listTrackers`, `createTracker`, `updateTracker`, `deleteTracker`, `testTracker`, `updateCapacityPolicy`, `releaseResourceLock`, `createTemplate`, `toggleTemplateEnabled`.
3. **`apps/web/src/lib/locales/en-US.ts` & `apps/web/src/lib/locales/zh-CN.ts`**:
   - Add paired bilingual keys for saving org settings, routing preset CRUD, project edit/delete/test connection results, tracker connections CRUD + test, capacity policy editing + lock release, and template creation + enable/disable toggle with exact key & placeholder parity.
4. **`apps/web/src/features/settings/SettingsLayout.tsx`**:
   - **`general`**: Fetch & persist org defaults (`defaultLocale`, `defaultBackend`, `defaultModel`, `defaultReviewerModel`) via `GET/PUT /api/v1/settings`.
   - **`repos`**: Add inline Edit form (`PATCH /api/v1/projects/:id`), Test Connection button (`POST /api/v1/projects/:id/test-connection` displaying status, latencyMs, and HEAD SHA), and Delete button (`DELETE /api/v1/projects/:id`) on every project card.
   - **`integrations`**: Live CRUD for `tracker_connections` (`GET/POST/PATCH/DELETE /api/v1/settings/trackers` + `POST .../test`), showing `secretRef` (`env://`/`vault://`/`kms://`), enable/disable switch, test result toast, and delete action.
   - **`models`**: Live **AI Model Routing Presets** table & composer backed by `GET/PUT /api/v1/settings` (`routingPresets`: `name`, `backend`, `model`, `reviewerBackend`, `reviewerModel`, `wireApi`, `gatewayRoute`), allowing create & delete of presets with zero raw secrets.
   - Polish `tokens` and `members` table headers to `text-[12px]` with `!isZh && 'uppercase tracking-[0.04em]'`.
5. **`apps/web/src/features/governance/CapacityPage.tsx` & `apps/web/src/features/governance/TemplatesPage.tsx`**:
   - `CapacityPage`: Add an editable Engineering Capacity Policy form calling `PUT /api/v1/capacity/policy` and an auditable Release Lock action per lock row calling `DELETE /api/v1/capacity/locks/:lockKey`.
   - `TemplatesPage`: Add a Register Template action (`POST /api/v1/templates`) inside the contract drawer and an Enable/Disable toggle button (`PATCH /api/v1/templates/:id`) on each template card.
6. **`apps/web/src/settings-hub.test.ts`**:
   - Test `isVerifiedMeAuthenticated` across `dev`, `local`, and `oidc` modes (verifying `local`/`oidc` succeed with verified `/auth/me` even when `/auth/status.authenticated` is `false`, and fail closed when `/auth/me` is `null` or `unauthenticated`).
   - Test every new `createApiClient` Settings Hub CRUD method (`getOrgSettings`, `updateOrgSettings`, `updateProject`, `deleteProject`, `testProjectConnection`, `getProjectRefs`, `listTrackers`, `createTracker`, `updateTracker`, `deleteTracker`, `testTracker`, `updateCapacityPolicy`, `releaseResourceLock`, `createTemplate`, `toggleTemplateEnabled`).

## Acceptance Criteria
1. `isVerifiedMeAuthenticated` fixes `local` and `oidc` session entry without weakening fail-closed auth.
2. All 9 Settings Hub tabs (`/settings/*`) are connected to live Control Plane APIs with zero read-only dead ends and zero raw secret inputs.
3. `CapacityPage` supports live engineering quota editing and auditable lock release; `TemplatesPage` supports creating and enabling/disabling templates.
4. All `apps/web` typecheck, unit tests (`i18n`, `craft-navigation`, `auth-account-ui`, `settings-hub`), and Vite build pass cleanly.
