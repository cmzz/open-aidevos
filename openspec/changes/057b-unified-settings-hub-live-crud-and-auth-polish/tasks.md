# Tasks: 057b-unified-settings-hub-live-crud-and-auth-polish

## Implementation Tasks
- [ ] Update `apps/web/src/lib/auth.tsx` to export and use `isVerifiedMeAuthenticated` so verified `local` and `oidc` `/api/v1/auth/me` responses authenticate cleanly without depending on public `/api/v1/auth/status.authenticated`.
- [ ] Update `apps/web/src/lib/types.ts` and `apps/web/src/lib/api.ts` with typed models and client methods for org settings, routing presets, project edit/delete/test/refs, tracker connections CRUD + test, capacity policy update, lock release, and template create/toggle.
- [ ] Update `apps/web/src/lib/locales/en-US.ts` and `apps/web/src/lib/locales/zh-CN.ts` with paired bilingual keys for all Settings Hub CRUD actions while preserving exact key and placeholder parity.
- [ ] Upgrade `apps/web/src/features/settings/SettingsLayout.tsx` (`general`, `repos`, `integrations`, `models`, plus `text-[12px]` table header polish on `tokens`/`members`) to full live CRUD.
- [ ] Upgrade `apps/web/src/features/governance/CapacityPage.tsx` (editable capacity policy form + auditable lock release) and `apps/web/src/features/governance/TemplatesPage.tsx` (register template + enable/disable toggle).
- [ ] Create `apps/web/src/settings-hub.test.ts` testing `isVerifiedMeAuthenticated` and all new Settings Hub API client methods.

## Verification
- `pnpm --filter @aidevos-open/web typecheck`
- `pnpm --filter @aidevos-open/web test`
- `pnpm --filter @aidevos-open/web build`
