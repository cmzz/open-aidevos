# Tasks: 063-settings-single-sidebar-focus-shell

- [ ] Add bilingual keys for `settings.backToWorkspace` and `settings.group.{personal,integrations,engine,organization}` to `apps/web/src/lib/locales/en-US.ts` and `apps/web/src/lib/locales/zh-CN.ts`.
- [ ] Export `isSettingsRoute`, `SETTINGS_NAV_GROUPS`, and `getBreadcrumbPrefix` in `apps/web/src/components/shell/AppShell.tsx` and implement single-sidebar Settings Focus Mode with remembered workspace return path and clean settings breadcrumb prefix.
- [ ] Remove the duplicate inner sidebar `<nav>` and redundant top gray header banner from `apps/web/src/features/settings/SettingsLayout.tsx`, replacing them with a clean centered content container while preserving all nine settings sections.
- [ ] Add unit tests in `apps/web/src/craft-navigation.test.ts` verifying `isSettingsRoute`, `SETTINGS_NAV_GROUPS`, `getBreadcrumbPrefix`, and bilingual parity for all new keys.
- [ ] Verify `@aidevos-open/web` typecheck, unit tests, and production build pass cleanly.
