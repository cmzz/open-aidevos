import React, { useEffect, useRef, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import * as Tooltip from '@radix-ui/react-tooltip';
import {
  ArrowLeft,
  Bot,
  Check,
  ChevronDown,
  Database,
  FolderGit2,
  Gauge,
  Keyboard,
  KeyRound,
  Languages,
  LogOut,
  Monitor,
  Moon,
  Plug,
  Plus,
  Search,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Sun,
  UserRound,
  Users,
  Workflow,
} from 'lucide-react';
import { useAuth } from '../../lib/auth';
import { cn } from '../../lib/cn';
import type { Locale, TranslationKey } from '../../lib/i18n';
import { useI18n } from '../../lib/i18n';
import { useTheme } from '../../lib/theme';
import {
  resolveSettingsPath,
  useWorkspace,
  type SettingsSection,
} from '../../lib/workspace';
import { BrandMark } from '../ui/BrandMark';
import { CommandPalette, PRIMARY_NAV_ITEMS } from './CommandPalette';
import { KeyboardShortcutsModal } from './KeyboardShortcutsModal';

const breadcrumbKeys: Record<SettingsSection, TranslationKey> = {
  general: 'settings.section.general',
  tokens: 'settings.section.tokens',
  repos: 'settings.section.repos',
  integrations: 'settings.section.integrations',
  models: 'settings.section.models',
  templates: 'settings.section.templates',
  capacity: 'settings.section.capacity',
  members: 'settings.section.members',
  auth: 'settings.section.auth',
};

const settingsSectionIcons: Record<
  SettingsSection,
  React.ComponentType<{ className?: string; strokeWidth?: number }>
> = {
  general: SlidersHorizontal,
  tokens: KeyRound,
  repos: Database,
  integrations: Plug,
  models: Bot,
  templates: Workflow,
  capacity: Gauge,
  members: Users,
  auth: ShieldCheck,
};

export interface SettingsNavGroup {
  id: 'personal' | 'integrations' | 'engine' | 'organization';
  translationKey: TranslationKey;
  sections: readonly SettingsSection[];
}

export const SETTINGS_NAV_GROUPS: readonly SettingsNavGroup[] = [
  {
    id: 'personal',
    translationKey: 'settings.group.personal',
    sections: ['general', 'tokens'],
  },
  {
    id: 'integrations',
    translationKey: 'settings.group.integrations',
    sections: ['repos', 'integrations'],
  },
  {
    id: 'engine',
    translationKey: 'settings.group.engine',
    sections: ['models', 'templates', 'capacity'],
  },
  {
    id: 'organization',
    translationKey: 'settings.group.organization',
    sections: ['members', 'auth'],
  },
];

export type BreadcrumbPrefix =
  | { kind: 'translation'; key: TranslationKey }
  | { kind: 'literal'; text: string };

export function isSettingsRoute(pathname: string): boolean {
  const normalizedPath = pathname.replace(/\/+$/, '');
  return normalizedPath === '/settings' || normalizedPath.startsWith('/settings/');
}

export function getBreadcrumbPrefix(
  pathname: string,
  activeProjectRepoId: string | null,
): BreadcrumbPrefix {
  if (isSettingsRoute(pathname)) {
    return { kind: 'translation', key: 'settings.title' };
  }
  const normalizedPath = pathname.replace(/\/+$/, '') || '/';
  if (
    normalizedPath === '/products' ||
    normalizedPath.startsWith('/products/') ||
    normalizedPath === '/plans' ||
    normalizedPath.startsWith('/plans/')
  ) {
    return { kind: 'translation', key: 'nav.console' };
  }
  if (activeProjectRepoId !== null) {
    return { kind: 'literal', text: activeProjectRepoId };
  }
  return { kind: 'translation', key: 'nav.console' };
}

export function getBreadcrumbKey(pathname: string): TranslationKey {
  const normalizedPath = pathname.replace(/\/+$/, '') || '/';

  if (normalizedPath.startsWith('/settings/')) {
    const section = normalizedPath.slice('/settings/'.length) as SettingsSection;
    return breadcrumbKeys[section] ?? 'settings.title';
  }
  if (normalizedPath === '/settings') return 'settings.title';
  if (normalizedPath.startsWith('/runs/')) return 'nav.workbench';
  if (normalizedPath === '/runs' || normalizedPath === '/fleet') return 'nav.runs';
  if (normalizedPath === '/inbox' || normalizedPath === '/reviews') return 'nav.inbox';
  if (normalizedPath === '/products' || normalizedPath.startsWith('/products/')) return 'nav.products';
  if (normalizedPath === '/plans' || normalizedPath.startsWith('/plans/')) return 'nav.plans';
  if (normalizedPath === '/issues') return 'issues.title';
  if (normalizedPath === '/specs') return 'specs.title';
  if (normalizedPath === '/templates') return 'settings.section.templates';
  if (normalizedPath === '/capacity') return 'settings.section.capacity';
  return 'nav.console';
}

export function formatCollapsedLocaleBadge(locale: Locale): '中' | 'EN' {
  return locale === 'zh-CN' ? '中' : 'EN';
}

export { SETTINGS_SECTIONS, resolveSettingsPath } from '../../lib/workspace';
export { PRIMARY_NAV_ITEMS };

export function AppShell(): React.ReactElement {
  const { auth, authStatus, logout, membershipRole, user } = useAuth();
  const { theme, cycleTheme } = useTheme();
  const { formatEnum, isZh, locale, t, toggleLocale } = useI18n();
  const {
    projects,
    activeProject,
    setActiveProjectId,
    runs,
    openSettings,
    setCommandOpen,
  } = useWorkspace();
  const location = useLocation();
  const navigate = useNavigate();
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const gChordTimerRef = useRef<number | null>(null);
  const awaitingGChordRef = useRef(false);
  const workspaceReturnPath = useRef('/runs');
  const settingsMode = isSettingsRoute(location.pathname);

  useEffect(() => {
    if (!settingsMode) {
      workspaceReturnPath.current = location.pathname;
    }
  }, [location.pathname, settingsMode]);

  useEffect(() => {
    const clearGChord = () => {
      awaitingGChordRef.current = false;
      if (gChordTimerRef.current !== null) {
        window.clearTimeout(gChordTimerRef.current);
        gChordTimerRef.current = null;
      }
    };

    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const isEditable =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        Boolean(target?.isContentEditable);
      if (isEditable || event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }

      if (event.key === '?') {
        event.preventDefault();
        setShortcutsOpen((open) => !open);
        clearGChord();
        return;
      }

      const lower = event.key.toLowerCase();
      if (awaitingGChordRef.current) {
        clearGChord();
        const routes: Record<string, string> = {
          i: '/inbox',
          p: '/products',
          l: '/plans',
          s: '/specs',
          r: '/runs',
          ',': resolveSettingsPath('general'),
        };
        const dest = routes[lower];
        if (dest) {
          event.preventDefault();
          navigate(dest);
        }
        return;
      }

      if (lower === 'g') {
        awaitingGChordRef.current = true;
        gChordTimerRef.current = window.setTimeout(clearGChord, 900);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      clearGChord();
    };
  }, [navigate]);

  const counts = {
    awaitingReview: runs.filter((run) => run.state === 'awaiting_review').length,
    active: runs.filter(
      (run) =>
        run.state === 'queued' || run.state === 'running' || run.state === 'publishing',
    ).length,
  };
  const accountAuthMode = authStatus?.authMode ?? auth?.authMode;
  const accountLabel =
    user?.email ??
    auth?.subject ??
    (accountAuthMode === 'dev' ? 'dev-operator@local' : '');
  const authModeLabel =
    accountAuthMode === 'oidc'
      ? 'OIDC'
      : accountAuthMode === 'local'
        ? isZh
          ? '本地认证'
          : 'Local Auth'
        : isZh
          ? '开发认证'
          : 'Dev Auth';
  const normalizedPath = location.pathname.replace(/\/+$/, '') || '/';
  const isIssuesSubTab =
    normalizedPath === '/plans' && new URLSearchParams(location.search).get('tab') === 'issues';
  const showRepoSwitcher =
    !settingsMode &&
    (normalizedPath === '/specs' ||
      normalizedPath === '/runs' ||
      normalizedPath.startsWith('/runs/') ||
      normalizedPath === '/inbox' ||
      normalizedPath === '/reviews' ||
      isIssuesSubTab);

  return (
    <Tooltip.Provider delayDuration={250}>
      <div className="flex h-screen w-screen flex-col overflow-hidden bg-[var(--surface-canvas)] text-[var(--text-primary)]">
        {/* GitHub-Style Dual-Row Global Header */}
        <header className="shrink-0 bg-[var(--surface-sidebar)] border-b border-[var(--border-default)]">
          {/* Row 1: Brand + Context Repo Switcher + Global Utilities */}
          <div className="mx-auto flex h-12 max-w-[1360px] items-center justify-between gap-4 px-5">
            <div className="flex min-w-0 items-center gap-2.5">
              <button
                type="button"
                onClick={() => navigate('/products')}
                className="flex items-center gap-2 rounded-[var(--radius-sm)] py-1 pr-1.5 hover:opacity-90 cursor-pointer"
              >
                <BrandMark title="aidevos-open" size={26} />
                <span className="text-[13.5px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
                  aidevos-open
                </span>
              </button>

              {settingsMode ? (
                <>
                  <span className="text-[15px] text-[var(--border-strong)] select-none">/</span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => navigate(workspaceReturnPath.current)}
                      className="inline-flex h-7 items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-elevated)] px-2.5 text-[12px] font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      <ArrowLeft className="h-3.5 w-3.5" />
                      {t('settings.backToWorkspace')}
                    </button>
                    <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                      {t('settings.title')}
                    </span>
                  </div>
                </>
              ) : showRepoSwitcher ? (
                <>
                  <span className="text-[15px] text-[var(--border-strong)] select-none">/</span>
                  <DropdownMenu.Root>
                  <DropdownMenu.Trigger asChild>
                    <button
                      type="button"
                      aria-label={t('nav.switchRepository')}
                      className="inline-flex h-7 max-w-[280px] items-center gap-1.5 rounded-[var(--radius-sm)] border border-transparent px-2 text-[13px] font-medium text-[var(--text-primary)] hover:border-[var(--border-default)] hover:bg-[var(--surface-elevated)] cursor-pointer"
                    >
                      <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                      <span className="truncate font-mono-tabular">
                        {activeProject ? activeProject.forgeRepoId : t('nav.noRepositories')}
                      </span>
                      {activeProject && (
                        <span className="hidden rounded-[var(--radius-xs)] border border-[var(--border-subtle)] bg-[var(--surface-recessed)] px-1.5 py-0.2 font-mono-tabular text-[10.5px] text-[var(--text-muted)] sm:inline">
                          {activeProject.defaultBranch}
                        </span>
                      )}
                      <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                    </button>
                  </DropdownMenu.Trigger>
                  <DropdownMenu.Portal>
                    <DropdownMenu.Content
                      align="start"
                      className="z-50 w-[280px] rounded-[var(--radius-md)] border border-[var(--border-default)] bg-[var(--surface-popover)] p-1.5 shadow-[var(--shadow-popover)]"
                      side="bottom"
                      sideOffset={6}
                    >
                      <div className="px-2 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                        {t('nav.switchRepository')}
                      </div>
                      {projects.length === 0 ? (
                        <div className="px-2 py-3 text-[12px] text-[var(--text-muted)]">
                          {t('nav.noRepositories')}
                        </div>
                      ) : (
                        projects.map((project) => {
                          const selected = project.id === activeProject?.id;
                          return (
                            <DropdownMenu.Item
                              key={project.id}
                              onSelect={() => setActiveProjectId(project.id)}
                              className="flex cursor-pointer items-center justify-between gap-2 rounded-[var(--radius-sm)] px-2 py-1.5 text-[12.5px] text-[var(--text-primary)] outline-none hover:bg-[var(--surface-hover)]"
                            >
                              <div className="min-w-0">
                                <div className="truncate font-mono-tabular font-medium">
                                  {project.forgeRepoId}
                                </div>
                                <div className="truncate text-[11px] text-[var(--text-muted)]">
                                  {formatEnum('forgeKind', project.forgeKind)} ·{' '}
                                  {project.defaultBranch}
                                </div>
                              </div>
                              {selected && (
                                <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary-text)]" />
                              )}
                            </DropdownMenu.Item>
                          );
                        })
                      )}
                      <DropdownMenu.Separator className="my-1.5 h-px bg-[var(--border-subtle)]" />
                      <DropdownMenu.Item
                        onSelect={() => openSettings('repos')}
                        className="flex cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1.5 text-[12px] font-medium text-[var(--text-secondary)] outline-none hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        {t('settings.addRepository')}
                      </DropdownMenu.Item>
                    </DropdownMenu.Content>
                  </DropdownMenu.Portal>
                </DropdownMenu.Root>
                </>
              ) : null}
            </div>

            {/* Right Global Utilities */}
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => setCommandOpen(true)}
                className="flex h-7 w-[180px] sm:w-[220px] cursor-pointer items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-elevated)] px-2.5 text-[12px] text-[var(--text-muted)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
              >
                <span className="inline-flex items-center gap-1.5 truncate">
                  <Search className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{t('common.search')}</span>
                </span>
                <kbd className="rounded-[var(--radius-xs)] border border-[var(--border-subtle)] bg-[var(--surface-recessed)] px-1 font-mono-tabular text-[11px]">
                  ⌘K
                </kbd>
              </button>

              <button
                type="button"
                onClick={() => setShortcutsOpen(true)}
                title={isZh ? '键盘快捷键 (?)' : 'Keyboard Shortcuts (?)'}
                aria-label={isZh ? '键盘快捷键' : 'Keyboard Shortcuts'}
                className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-elevated)] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
              >
                <Keyboard className="h-3.5 w-3.5" />
              </button>

              <button
                type="button"
                onClick={cycleTheme}
                title={t('command.toggleTheme')}
                aria-label={t('command.toggleTheme')}
                className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-elevated)] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
              >
                {theme === 'light' ? (
                  <Sun className="h-3.5 w-3.5" />
                ) : theme === 'oled' ? (
                  <Monitor className="h-3.5 w-3.5" />
                ) : (
                  <Moon className="h-3.5 w-3.5" />
                )}
              </button>

              <button
                type="button"
                onClick={toggleLocale}
                title={isZh ? t('common.switchToEnglish') : t('common.switchToChinese')}
                className="inline-flex h-7 items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-elevated)] px-2 text-[11.5px] font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <Languages className="h-3.5 w-3.5" />
                <span>{formatCollapsedLocaleBadge(locale)}</span>
              </button>

              {/* Account & Settings Menu */}
              <DropdownMenu.Root>
                <DropdownMenu.Trigger asChild>
                  <button
                    type="button"
                    aria-label={t('settings.title')}
                    className="inline-flex h-7 items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-elevated)] px-2 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--surface-hover)] cursor-pointer"
                  >
                    <UserRound className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                    <span className="hidden max-w-[120px] truncate md:inline">
                      {user?.email?.split('@')[0] ?? 'operator'}
                    </span>
                    <ChevronDown className="h-3 w-3 text-[var(--text-muted)]" />
                  </button>
                </DropdownMenu.Trigger>
                <DropdownMenu.Portal>
                  <DropdownMenu.Content
                    align="end"
                    side="bottom"
                    sideOffset={6}
                    className="z-50 w-[220px] rounded-[var(--radius-md)] border border-[var(--border-default)] bg-[var(--surface-popover)] p-1.5 shadow-[var(--shadow-popover)]"
                  >
                    <div className="px-2 py-1.5">
                      <div className="truncate text-[12.5px] font-medium text-[var(--text-primary)]">
                        {accountLabel}
                      </div>
                      <div className="text-[11px] text-[var(--text-muted)]">
                        {authModeLabel}
                        {membershipRole ? ` · ${membershipRole}` : ''}
                      </div>
                    </div>
                    <DropdownMenu.Separator className="my-1 h-px bg-[var(--border-subtle)]" />
                    <DropdownMenu.Item
                      onSelect={() => openSettings('general')}
                      className="flex cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1.5 text-[12.5px] text-[var(--text-primary)] outline-none hover:bg-[var(--surface-hover)]"
                    >
                      <Settings className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                      {t('settings.title')}
                    </DropdownMenu.Item>
                    <DropdownMenu.Item
                      onSelect={() => openSettings('tokens')}
                      className="flex cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1.5 text-[12.5px] text-[var(--text-primary)] outline-none hover:bg-[var(--surface-hover)]"
                    >
                      <KeyRound className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                      {t('settings.section.tokens')}
                    </DropdownMenu.Item>
                    {(accountAuthMode === 'oidc' || accountAuthMode === 'local') && (
                      <>
                        <DropdownMenu.Separator className="my-1 h-px bg-[var(--border-subtle)]" />
                        <DropdownMenu.Item
                          onSelect={() => void logout()}
                          className="flex cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1.5 text-[12.5px] text-[var(--status-danger-fg)] outline-none hover:bg-[var(--surface-hover)]"
                        >
                          <LogOut className="h-3.5 w-3.5" />
                          {t('auth.signOut')}
                        </DropdownMenu.Item>
                      </>
                    )}
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              </DropdownMenu.Root>
            </div>
          </div>

          {/* Row 2: GitHub Underline Primary Tabs (100% consistent across all 5 routes!) */}
          <nav
            aria-label="Primary Navigation"
            className="mx-auto flex h-10 max-w-[1360px] items-center gap-1 overflow-x-auto px-5"
          >
            {settingsMode
              ? SETTINGS_NAV_GROUPS.flatMap((g) => g.sections).map((section) => {
                  const Icon = settingsSectionIcons[section];
                  return (
                    <NavLink
                      key={section}
                      to={resolveSettingsPath(section)}
                      className={({ isActive }) =>
                        cn(
                          'relative inline-flex h-full shrink-0 items-center gap-1.5 px-3 text-[12.5px] font-medium transition-colors',
                          isActive
                            ? 'text-[var(--text-primary)] after:absolute after:inset-x-1 after:bottom-0 after:h-[2px] after:rounded-full after:bg-[var(--text-primary)]'
                            : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                        )
                      }
                    >
                      <Icon className="h-3.5 w-3.5 opacity-80" />
                      <span>{t(breadcrumbKeys[section])}</span>
                    </NavLink>
                  );
                })
              : PRIMARY_NAV_ITEMS.map((item) => {
                  const Icon = item.icon;
                  const count = item.countKey ? counts[item.countKey] : 0;
                  return (
                    <NavLink
                      key={item.to}
                      to={item.to}
                      className={({ isActive }) =>
                        cn(
                          'relative inline-flex h-full shrink-0 items-center gap-1.5 px-3 text-[13px] font-medium transition-colors',
                          isActive
                            ? 'text-[var(--text-primary)] after:absolute after:inset-x-1 after:bottom-0 after:h-[2px] after:rounded-full after:bg-[var(--text-primary)]'
                            : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                        )
                      }
                    >
                      <Icon className="h-4 w-4 opacity-80" strokeWidth={1.75} />
                      <span>{t(item.translationKey)}</span>
                      {count > 0 && (
                        <span className="ml-0.5 rounded-full bg-[var(--surface-recessed)] border border-[var(--border-subtle)] px-1.5 py-0.2 font-mono-tabular text-[11px] text-[var(--text-secondary)]">
                          {count}
                        </span>
                      )}
                    </NavLink>
                  );
                })}
          </nav>
        </header>

        {/* Unified Scrollable Page Canvas (Identical across all 5 menus!) */}
        <main className="flex-1 overflow-y-auto bg-[var(--surface-canvas)]">
          <Outlet />
        </main>
      </div>

      <CommandPalette onOpenShortcuts={() => setShortcutsOpen(true)} />
      <KeyboardShortcutsModal open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
    </Tooltip.Provider>
  );
}
