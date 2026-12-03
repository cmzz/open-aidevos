# Proposal: 055b-craft-design-system-four-item-nav-and-settings-hub

## Summary
Upgrade `apps/web` from an English-only, micro-font, AI-boilerplate monitoring shell into a refined bilingual (`zh-CN` / `en-US`) Human-AI Engineering Console with a bespoke geometric `BrandMark`, balanced collapsed sidebar geometry, legible CJK-ready typography (`14px` base, `>=12px` labels), a focused 4-item primary delivery navigation (`/inbox`, `/issues`, `/specs`, `/runs`), and a full-page `/settings/*` System Settings Hub that replaces the top-level `Governance` section and cramped `SettingsModal`.

## Target Paths
- `apps/web/src/components/ui/BrandMark.tsx`
- `apps/web/src/components/ui/Badge.tsx`
- `apps/web/src/components/ui/Button.tsx`
- `apps/web/src/styles/globals.css`
- `apps/web/src/styles/tokens.css`
- `apps/web/src/components/shell/AppShell.tsx`
- `apps/web/src/components/shell/CommandPalette.tsx`
- `apps/web/src/features/settings/SettingsLayout.tsx`
- `apps/web/src/features/fleet/FleetPage.tsx`
- `apps/web/src/features/reviews/ReviewQueuePage.tsx`
- `apps/web/src/features/specs/SpecsPage.tsx`
- `apps/web/src/features/issues/IssuesPage.tsx`
- `apps/web/src/features/governance/TemplatesPage.tsx`
- `apps/web/src/features/governance/CapacityPage.tsx`
- `apps/web/src/App.tsx`
- `apps/web/src/lib/workspace.tsx`
- `apps/web/src/craft-navigation.test.ts`

## Design & Requirements
1. **Bespoke Brand Identity & Collapsed Sidebar Precision**:
   - Create `apps/web/src/components/ui/BrandMark.tsx` rendering a crisp geometric custom SVG brand mark (retiring the generic purple `ShieldCheck` icon from `AppShell.tsx`).
   - Fix collapsed sidebar header alignment in `AppShell.tsx` so `BrandMark` is perfectly centered (`justify-center px-0`) inside the collapsed rail.
   - Fix collapsed sidebar footer: never render a bare 8px dot; render a proper icon button with a live connection status indicator dot overlaid cleanly, a clear Settings navigation link (`/settings/general`), a 1-click `中文 / EN` locale toggle button, and accessible Radix Tooltips when collapsed.
2. **Legible Craft Typography & CJK Readiness**:
   - Update `apps/web/src/styles/globals.css` and `apps/web/src/styles/tokens.css` to add CJK-friendly system sans fonts (`'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans SC'`) and raise base body size to `14px` with `line-height: 1.55`.
   - Upgrade `Badge.tsx` text from `11.5px` to `12px`, `Button.tsx` sizes to `xs: 12px`, `sm: 13px`, `md: 13.5px`, and eliminate micro `10px`/`10.5px`/`11px` labels across `AppShell.tsx` and `CommandPalette.tsx`.
   - Avoid `uppercase` and wide letter-spacing on Chinese labels when `isZh` is true.
3. **4-Item Primary Delivery Navigation & Full-Page `/settings/*` Hub**:
   - Restructure `AppShell.tsx` primary navigation to exactly 4 delivery items (removing the top-level `Governance` section):
     - `/inbox` (`t('nav.inbox')` — 待我处理 / Inbox, badge showing `awaiting_review` count)
     - `/issues` (`t('nav.issues')` — 需求与议题 / Issues & Topics)
     - `/specs` (`t('nav.specs')` — 代码库规范 / Specs)
     - `/runs` (`t('nav.runs')` — 执行大厅 / Runs, badge showing active/queued count)
   - Keep legacy routes working seamlessly in `App.tsx`: `/` redirects to `/runs`, `/fleet` redirects to `/runs`, `/reviews` redirects to `/inbox`, `/templates` redirects to `/settings/templates`, and `/capacity` redirects to `/settings/capacity`.
   - Create `apps/web/src/features/settings/SettingsLayout.tsx` providing a clean full-page System Settings layout with a left sub-navigation covering all 9 sections (`/settings/general`, `/settings/tokens`, `/settings/repos`, `/settings/integrations`, `/settings/models`, `/settings/templates`, `/settings/capacity`, `/settings/members`, `/settings/auth`):
     - `general`: Language switcher (`简体中文` / `English`), Theme switcher (`Obsidian Dark` / `Paper Light` / `OLED`), and default backend/model overrides.
     - `repos`: Full-page connected repositories list and repository registration form (migrating the form out of `SettingsModal` onto a spacious page).
     - `templates`: Renders `TemplatesPage` embedded cleanly inside the Settings Hub.
     - `capacity`: Renders `CapacityPage` embedded cleanly inside the Settings Hub.
     - `auth`: Displays current auth mode, subject, organization, roles, and session controls (no billing/commercial UI).
     - `tokens`, `integrations`, `models`, `members`: Clean structured Settings Hub panels displaying current workspace posture and localized descriptions ready for Wave 18/19 live CRUD wiring.
   - Update `WorkspaceContext` (`openSettings`) and `AppShell` / `CommandPalette` so opening settings navigates to `/settings/:section` cleanly (no cramped `SettingsModal` overlay needed).
4. **End-to-End Bilingual Wiring & Plain Human Copy**:
   - Wrap `App.tsx` with `I18nProvider` from `./lib/i18n`.
   - Wire `useI18n()` (`t`, `formatEnum`, `locale`, `toggleLocale`, `isZh`) across `AppShell.tsx`, `CommandPalette.tsx`, `SettingsLayout.tsx`, `FleetPage.tsx`, `ReviewQueuePage.tsx`, `SpecsPage.tsx`, `IssuesPage.tsx`, `TemplatesPage.tsx`, and `CapacityPage.tsx` so switching between `中文` and `EN` immediately updates navigation, breadcrumbs, page titles/subtitles, KPI cards, status badges (no raw `awaiting_review` / `triage_queued` enum leakage), buttons, and empty states.
   - Remove raw SQL/RFC jargon (`quota_policies`, `resource_locks`, `Kahn's topological sort`, `RFC`, `Strictly read-only inspection`) from human-facing page subtitles, replacing them with clear localized product copy from `i18n`.
5. **Unit Tests (`apps/web/src/craft-navigation.test.ts`)**:
   - Export pure navigation & route-mapping helpers (`PRIMARY_NAV_ITEMS`, `SETTINGS_SECTIONS`, `resolveSettingsPath`, `getBreadcrumbKey`) and test that primary navigation contains exactly the 4 delivery items (`/inbox`, `/issues`, `/specs`, `/runs`), Settings Hub contains all 9 sections, legacy route mappings resolve properly, and every breadcrumb & nav translation key exists in both `en-US` and `zh-CN`.

## Non-Goals
- Do NOT touch `apps/control-plane/**` or `packages/**` in this change (keep strict zero-overlap with backend waves).
- Do NOT introduce billing, pricing, or commercial UI elements.

## Acceptance Criteria
1. `BrandMark` replaces `ShieldCheck` as the product logo and aligns centered in the collapsed sidebar rail.
2. Collapsed sidebar footer displays clean icon controls with tooltips (no bare 8px status dot) plus a 1-click `中文 / EN` language switcher.
3. Base typography uses `14px` with CJK font stack, and primary controls/badges/nav items avoid sub-12px micro-text.
4. Primary sidebar contains exactly 4 delivery items (`/inbox`, `/issues`, `/specs`, `/runs`) with no top-level `Governance` group; `Templates` and `Capacity` live inside `/settings/templates` and `/settings/capacity`, with legacy route redirects preserved.
5. `I18nProvider` wraps `App.tsx`, and switching language updates navigation, breadcrumbs, page headers, status badges, and Settings Hub between idiomatic `zh-CN` and `en-US`.
6. All web typechecks, unit tests (including `craft-navigation.test.ts`), and production Vite build pass cleanly.
