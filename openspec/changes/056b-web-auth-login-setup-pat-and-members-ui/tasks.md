# Tasks: 056b-web-auth-login-setup-pat-and-members-ui

## Implementation Tasks
- [ ] Update `apps/web/src/lib/types.ts` and `apps/web/src/lib/api.ts` to include `credentials: 'same-origin'` and typed account, auth status, setup, login, logout, PAT CRUD, and org member RBAC methods.
- [ ] Update `apps/web/src/lib/auth.tsx` to load `/api/v1/auth/status`, expose `resolveAuthGateMode`, `setupLocalAdmin`, `loginLocal`, `logout`, and enforce fail-closed login gating in `local` and `oidc` modes.
- [ ] Update `apps/web/src/lib/locales/en-US.ts` and `apps/web/src/lib/locales/zh-CN.ts` with `local` auth mode, `owner`/`maintainer`/`reviewer` member role enums, and bilingual copy for setup, login, PATs, and member management.
- [ ] Upgrade `apps/web/src/components/shell/AuthGate.tsx` to render the bilingual First-Run Admin Setup Wizard, Local Login, and OIDC Corporate SSO screens using `BrandMark`.
- [ ] Upgrade `apps/web/src/features/settings/SettingsLayout.tsx` (`/settings/tokens`, `/settings/members`, `/settings/auth`) with live PAT CRUD (once-only reveal + copy + revoke) and live Org Members CRUD/RBAC, and upgrade `apps/web/src/components/shell/AppShell.tsx` with an Account dropdown menu.
- [ ] Create `apps/web/src/auth-account-ui.test.ts` testing `resolveAuthGateMode` and all new account/PAT/member API client requests and `credentials: 'same-origin'`.

## Verification
- `pnpm --filter @aidevos-open/web typecheck`
- `pnpm --filter @aidevos-open/web test`
- `pnpm --filter @aidevos-open/web build`
