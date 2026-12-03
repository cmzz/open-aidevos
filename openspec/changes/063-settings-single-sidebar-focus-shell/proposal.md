# Proposal: Single-Sidebar Focus Shell for Settings

## Motivation

Navigating to Settings currently renders two sidebars side-by-side: the primary 244px delivery workspace sidebar stays visible while SettingsLayout renders a second 230px vertical settings sidebar directly beside it. In addition, the top bar displays the active repository name alongside the settings section name, immediately above a redundant gray banner displaying a conflicting breadcrumb, a large Settings heading, and a multi-item summary sentence. All nine settings sections are also presented in a single ungrouped flat list mixing personal preferences, external integrations, delivery engine configuration, and organization security.

This change introduces a Linear-style single-sidebar Settings Focus Mode inside AppShell and removes the duplicate sidebar and redundant header banner from SettingsLayout.

## Target Paths

- apps/web/src/components/shell/AppShell.tsx
- apps/web/src/features/settings/SettingsLayout.tsx
- apps/web/src/lib/locales/en-US.ts
- apps/web/src/lib/locales/zh-CN.ts
- apps/web/src/craft-navigation.test.ts

## Design

### 1. Settings Focus Mode Navigation Contract in AppShell

Export pure, testable helpers and constants from AppShell:
- `isSettingsRoute(pathname: string): boolean` returning true for `/settings` and `/settings/*` (normalizing trailing slashes).
- `SETTINGS_NAV_GROUPS`: ordered array of four semantic groups partitioning all nine `SETTINGS_SECTIONS` without duplicates or omissions:
  1. `personal` (`settings.group.personal`): `general`, `tokens`
  2. `integrations` (`settings.group.integrations`): `repos`, `integrations`
  3. `engine` (`settings.group.engine`): `models`, `templates`, `capacity`
  4. `organization` (`settings.group.organization`): `members`, `auth`
- `getBreadcrumbPrefix(pathname: string, activeProjectRepoId: string | null)`: returns `{ kind: 'translation', key: 'settings.title' }` whenever `isSettingsRoute(pathname)` is true (never showing a repository slug on organization/account settings), `{ kind: 'literal', text: activeProjectRepoId }` on non-settings routes when a project is active, or `{ kind: 'translation', key: 'nav.console' }` when no project is selected.

When `isSettingsRoute(location.pathname)` is true in `AppShell`:
- Remember the last visited non-settings pathname (defaulting to `/runs`) so the user can return cleanly.
- Switch the single `<aside>` sidebar into Settings Focus Mode:
  - Replace the repository switcher block at the top with a clear Back-to-Workspace button (`ArrowLeft` icon + `settings.backToWorkspace` label, with tooltip when collapsed) that navigates back to the remembered workspace route.
  - Replace the delivery navigation list with the four grouped settings sections from `SETTINGS_NAV_GROUPS`, rendering muted group headers (hidden when collapsed) and `NavLink` items pointing to `resolveSettingsPath(section)` with per-section Lucide icons and collapsed tooltips.
  - Omit the redundant bottom Settings nav link while already in Settings Focus Mode while preserving the user account menu, sidebar collapse/expand control, and locale toggle.
- Render the top bar breadcrumb using `getBreadcrumbPrefix` and `getBreadcrumbKey` so settings pages show a clean `Settings / <Section>` (`系统设置 / <当前分类>`) breadcrumb without repeating the repository slug.

When not on a settings route, preserve the existing delivery sidebar, repository switcher, primary delivery links, badges, and footer controls identically.

### 2. Clean Single-Column Content Canvas in SettingsLayout

- Remove the duplicate top gray header banner (`nav.console` / `settings.title` breadcrumb, large `h1`, and subtitle) from `SettingsLayout`.
- Remove the duplicate inner `<nav>` sidebar and the two-column `lg:grid-cols-[230px_minmax(0,1fr)]` grid wrapper from `SettingsLayout`.
- Render a clean, spacious single-column content container (`mx-auto w-full max-w-[1040px] px-6 py-6 space-y-4`) housing the active settings section panels, forms, and embedded governance views (`TemplatesPage` and `CapacityPage`) without altering any settings API behavior, queries, mutations, or route redirects.

### 3. Bilingual Localization & Tests

- Add bilingual keys to both `en-US.ts` and `zh-CN.ts`:
  - `settings.backToWorkspace` (`Back to workspace` / `返回工作台`)
  - `settings.group.personal` (`Personal` / `个人`)
  - `settings.group.integrations` (`Integrations` / `集成与连接`)
  - `settings.group.engine` (`Delivery Engine` / `交付引擎`)
  - `settings.group.organization` (`Organization` / `组织与安全`)
- Extend `craft-navigation.test.ts` to verify `isSettingsRoute`, `SETTINGS_NAV_GROUPS` complete partition of `SETTINGS_SECTIONS`, `getBreadcrumbPrefix` behavior for settings vs workspace routes, and bilingual parity for all new keys.

## Acceptance Criteria

1. `AppShell.tsx` exports `isSettingsRoute`, `SETTINGS_NAV_GROUPS`, and `getBreadcrumbPrefix`, and preserves all existing exports (`getBreadcrumbKey`, `PRIMARY_NAV_ITEMS`, `SETTINGS_SECTIONS`, `resolveSettingsPath`, `formatCollapsedLocaleBadge`).
2. When viewing any `/settings` or `/settings/*` route, `AppShell` renders a single Settings Focus Mode sidebar containing a Back-to-Workspace action returning to the prior non-settings route (default `/runs`) and the four grouped settings sections covering all nine `SETTINGS_SECTIONS`.
3. Top bar breadcrumbs on `/settings/*` display `Settings / <Section>` via `getBreadcrumbPrefix` and never prefix the active repository slug.
4. `SettingsLayout.tsx` no longer renders a duplicate `<nav>` sidebar or the redundant top gray `settings.title` banner, while keeping all nine settings sections, forms, and redirects intact.
5. `en-US.ts` and `zh-CN.ts` include non-empty translations for `settings.backToWorkspace` and all four `settings.group.*` keys with strict key parity.
6. `craft-navigation.test.ts` covers `isSettingsRoute`, `SETTINGS_NAV_GROUPS`, `getBreadcrumbPrefix`, and bilingual parity for the new keys, and all workspace typecheck, test, and build checks pass.

## Verification

- `pnpm --filter @aidevos-open/web typecheck`
- `pnpm --filter @aidevos-open/web test`
- `pnpm --filter @aidevos-open/web build`
