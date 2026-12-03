# Proposal: 056b-web-auth-login-setup-pat-and-members-ui

## Summary
Wire the complete bilingual enterprise Account, First-Run Admin Setup Wizard, Local Login / OIDC SSO Login, Personal Access Token (PAT) Management, and Organization Members RBAC UI in `apps/web` against the `056a` Control Plane endpoints, retiring manual raw-JWT pasting as the primary login experience while preserving fail-closed `AUTH_MODE=oidc` and zero-secret browser posture.

## Target Paths
- `apps/web/src/lib/types.ts`
- `apps/web/src/lib/api.ts`
- `apps/web/src/lib/auth.tsx`
- `apps/web/src/lib/locales/en-US.ts`
- `apps/web/src/lib/locales/zh-CN.ts`
- `apps/web/src/components/shell/AuthGate.tsx`
- `apps/web/src/components/shell/AppShell.tsx`
- `apps/web/src/features/settings/SettingsLayout.tsx`
- `apps/web/src/auth-account-ui.test.ts`

## Security & Architecture Guardrails
1. **Zero Commercialization**: Zero billing, pricing, subscription, or commercial account UI.
2. **Fail-Closed Auth**: In `local` and `oidc` modes, unauthenticated users MUST remain gated behind `AuthGate` with zero dev/default-org fallback. Any manual Bearer/PAT token entered in the UI stays strictly in React memory (`never` persisted to `localStorage`).
3. **Once-Only PAT Reveal**: Plaintext `aid_pat_...` values returned from `POST /api/v1/auth/tokens` are shown in a dismissible copy banner once and cleared when dismissed or navigated away.

## Design & Requirements
1. **`apps/web/src/lib/types.ts` & `apps/web/src/lib/api.ts`**:
   - Ensure `fetch` requests pass `credentials: 'same-origin'` so HttpOnly `aidevos_session` cookies are included automatically.
   - Add typed models (`AccountRole`, `AuthStatusInfo`, `UserProfile`, `ApiTokenSummary`, `CreatedApiTokenResponse`, `OrgMemberEntry`) and API client methods:
     - `getAuthStatus()` (`GET /api/v1/auth/status`)
     - `setupLocalAdmin(input)` (`POST /api/v1/auth/setup`)
     - `loginLocal(input)` (`POST /api/v1/auth/login`)
     - `logoutSession()` (`POST /api/v1/auth/logout`)
     - `switchOrg(orgId)` (`POST /api/v1/auth/switch-org`)
     - `listApiTokens()`, `createApiToken(input)`, `revokeApiToken(id)` (`/api/v1/auth/tokens`)
     - `listOrgMembers()`, `addOrgMember(input)`, `updateOrgMemberRole(userId, role)`, `removeOrgMember(userId)` (`/api/v1/org/members`)
2. **`apps/web/src/lib/auth.tsx`**:
   - Query `/api/v1/auth/status` alongside `/healthz` and `/api/v1/auth/me` (with `credentials: 'same-origin'`).
   - Expose `authStatus`, `user`, `membershipRole`, `setupLocalAdmin`, `loginLocal`, and `logout` (calls `POST /api/v1/auth/logout`, clears in-memory token, refreshes auth state).
   - Set `requiresLogin = true` whenever `(authMode === 'local' || authMode === 'oidc') && !isAuthenticated`.
   - Export a pure helper `resolveAuthGateMode(authStatus, authMode)` returning `'setup' | 'local_login' | 'oidc_login'` for unit testing.
3. **`apps/web/src/lib/locales/en-US.ts` & `apps/web/src/lib/locales/zh-CN.ts`**:
   - Add `'local'` to `authMode` enum maps and `'owner' | 'maintainer' | 'reviewer'` to `memberRole` enum maps in both locales.
   - Add paired bilingual keys for setup wizard, local login, corporate OIDC SSO button, PAT creation/once-only copy warning/revocation, and member invite/role-update/remove controls while keeping exact `en-US` / `zh-CN` key and placeholder parity.
4. **`apps/web/src/components/shell/AuthGate.tsx`**:
   - Replace generic `ShieldCheck` with `BrandMark` and add a top-right `中文 / EN` language switcher.
   - Render the appropriate mode based on `resolveAuthGateMode`:
     - `'setup'`: First-Run Admin Setup Wizard (Display Name, Email, Password, Confirm Password, optional Org Slug → `POST /api/v1/auth/setup`).
     - `'local_login'`: Email + Password login form (`POST /api/v1/auth/login`) with clean error feedback, plus collapsible "Sign in with Personal Access Token (Memory-Only)" fallback.
     - `'oidc_login'`: Primary "Sign in with Corporate SSO (OIDC)" button redirecting to `/api/v1/auth/oidc/login` when `authStatus?.oidc.browserConfigured`, plus collapsible "Bearer / PAT Token (Memory-Only)" form.
5. **`apps/web/src/features/settings/SettingsLayout.tsx` & `apps/web/src/components/shell/AppShell.tsx`**:
   - **`/settings/tokens`**: Wire live `listApiTokens`, `createApiToken` (name, role selector `viewer`/`reviewer`/`maintainer`/`owner`, optional expiry), once-only `aid_pat_...` reveal banner with 1-click copy, token table with status & `lastUsedAt`, and Revoke button (`DELETE /api/v1/auth/tokens/:id`).
   - **`/settings/members`**: Wire live `listOrgMembers`, add-member form (`email`, `displayName`, `password`, `role`), inline role dropdown calling `PATCH /api/v1/org/members/:userId`, and Remove button calling `DELETE /api/v1/org/members/:userId` with friendly toast feedback on `409 last_owner`.
   - **`/settings/auth`**: Display live `authStatus` (`authMode`, OIDC verifier/browser status, current user email/displayName/roles) and real Sign Out (`logout()`).
   - **`AppShell.tsx`**: Upgrade the sidebar footer identity button into a clean Account dropdown menu (displaying user name/email, role badge, shortcuts to `/settings/tokens`, `/settings/members`, `/settings/auth`, and Sign Out in non-dev modes).
6. **`apps/web/src/auth-account-ui.test.ts`**:
   - Test `resolveAuthGateMode` across `local` (`setupRequired: true/false`) and `oidc` modes.
   - Test `createApiClient` methods for `setupLocalAdmin`, `loginLocal`, `logoutSession`, `listApiTokens`, `createApiToken`, `revokeApiToken`, `listOrgMembers`, `addOrgMember`, `updateOrgMemberRole`, and `removeOrgMember` verifying exact URLs, HTTP methods, JSON bodies, and `credentials: 'same-origin'`.

## Acceptance Criteria
1. First-run `AUTH_MODE=local` renders the bilingual Admin Setup Wizard and signs in via HttpOnly session cookie; subsequent visits render Email + Password login.
2. `AUTH_MODE=oidc` renders Corporate SSO redirect when `oidc.browserConfigured` alongside memory-only token fallback with zero dev/default-org fallback.
3. `/settings/tokens` supports live PAT create (once-only reveal + copy), list, and revoke; `/settings/members` supports live member list, add, role change, and remove.
4. `AppShell` footer provides a clean bilingual account menu with quick navigation and Sign Out.
5. All `apps/web` typecheck, unit tests (including `i18n.test.ts`, `craft-navigation.test.ts`, and `auth-account-ui.test.ts`), and Vite build pass cleanly.
