# Tasks: 055b-craft-design-system-four-item-nav-and-settings-hub

## Implementation Tasks
- [ ] Create `apps/web/src/components/ui/BrandMark.tsx` with a bespoke geometric SVG brand mark.
- [ ] Update `apps/web/src/styles/globals.css`, `apps/web/src/styles/tokens.css`, `apps/web/src/components/ui/Badge.tsx`, and `apps/web/src/components/ui/Button.tsx` for CJK-ready typography (`14px` base) and legible `>=12px` badges/controls.
- [ ] Refactor `apps/web/src/components/shell/AppShell.tsx` and `apps/web/src/components/shell/CommandPalette.tsx` to use `BrandMark`, fix collapsed sidebar centering and footer icons/tooltips, add a 1-click `中文 / EN` switcher, trim primary nav to 4 delivery items (`/inbox`, `/issues`, `/specs`, `/runs`), remove top-level `Governance`, and link Settings to `/settings/general`.
- [ ] Create `apps/web/src/features/settings/SettingsLayout.tsx` implementing the full-page 9-section System Settings Hub (`/settings/general`, `tokens`, `repos`, `integrations`, `models`, `templates`, `capacity`, `members`, `auth`) and update `apps/web/src/lib/workspace.tsx` and `apps/web/src/App.tsx` with `I18nProvider`, new routes, and legacy redirects (`/fleet`, `/reviews`, `/templates`, `/capacity`).
- [ ] Wire `useI18n()` (`t` and `formatEnum`) and clean human-friendly copy across `FleetPage.tsx`, `ReviewQueuePage.tsx`, `SpecsPage.tsx`, `IssuesPage.tsx`, `TemplatesPage.tsx`, and `CapacityPage.tsx`, removing raw SQL/RFC jargon from subtitles and raw enum values from status badges.
- [ ] Create `apps/web/src/craft-navigation.test.ts` validating the 4-item primary nav contract, 9-section Settings Hub routes, breadcrumb translation keys, and bilingual parity.

## Verification
- `pnpm --filter @aidevos-open/web typecheck`
- `pnpm --filter @aidevos-open/web test`
- `pnpm --filter @aidevos-open/web build`
