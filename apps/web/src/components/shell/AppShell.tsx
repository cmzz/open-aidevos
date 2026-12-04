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
  PanelLeftClose,
  PanelLeftOpen,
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
  const [collapsed, setCollapsed] = useState(false);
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

      if (event.key === '[') {
        event.preventDefault();
        setCollapsed((current) => !current);
        clearGChord();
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

  const breadcrumbPrefix = getBreadcrumbPrefix(
    location.pathname,
    activeProject?.forgeRepoId ?? null,
  );
  const counts = {
    awaitingReview: runs.filter((run) => run.state === 'awaiting_review').length,
    active: runs.filter(
      (run) =>
        run.state === 'queued' || run.state === 'running' || run.state === 'publishing',
    ).length,
  };
  const accountAuthMode = authStatus?.authMode ?? auth?.authMode;

  return (
    <Tooltip.Provider delayDuration={250}>
      <div className="flex h-screen w-screen overflow-hidden bg-[var(--surface-canvas)] text-[var(--text-primary)]">
        <aside
          className={cn(
            'flex flex-col shrink-0 bg-[var(--surface-sidebar)] border-r border-[var(--border-subtle)] transition-[width] duration-[180ms] ease-[var(--ease-standard)]',
            collapsed ? 'w-[56px]' : 'w-[244px]',
          )}
        >
          <div
            className={cn(
              'flex h-12 shrink-0 items-center border-b border-[var(--border-subtle)]',
              collapsed ? 'justify-center px-0' : 'justify-between px-3',
            )}
          >
            <div className="flex min-w-0 items-center gap-2">
              <BrandMark title="aidevos-open" size={28} />
              {!collapsed && (
                <div className="min-w-0">
                  <div className="truncate text-[13.5px] font-semibold leading-tight text-[var(--text-primary)]">
                    aidevos-open
                  </div>
                  <div className="truncate text-[12px] leading-tight text-[var(--text-muted)]">
                    {t('common.tagline')}
                  </div>
                </div>
              )}
            </div>
            {!collapsed && (
              <button
                type="button"
                onClick={() => setCollapsed(true)}
                title={`${t('nav.collapseSidebar')} ([)`}
                className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-[var(--radius-xs)] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
              >
                <PanelLeftClose className="h-4 w-4" />
              </button>
            )}
          </div>

          <div className="border-b border-[var(--border-subtle)] p-2">
            {settingsMode ? (
              <Tooltip.Root>
                <Tooltip.Trigger asChild>
                  <button
                    type="button"
                    onClick={() => navigate(workspaceReturnPath.current)}
                    aria-label={t('settings.backToWorkspace')}
                    className={cn(
                      'flex w-full cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] px-2 py-2 text-left text-[13px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]',
                      collapsed && 'justify-center px-0',
                    )}
                  >
                    <ArrowLeft className="h-4 w-4 shrink-0" />
                    {!collapsed && <span>{t('settings.backToWorkspace')}</span>}
                  </button>
                </Tooltip.Trigger>
                {collapsed && (
                  <Tooltip.Portal>
                    <Tooltip.Content
                      className="z-50 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-elevated)] px-2.5 py-1 text-[12px] text-[var(--text-primary)] shadow-[var(--shadow-popover)]"
                      side="right"
                      sideOffset={8}
                    >
                      {t('settings.backToWorkspace')}
                    </Tooltip.Content>
                  </Tooltip.Portal>
                )}
              </Tooltip.Root>
            ) : (
              <DropdownMenu.Root>
                <DropdownMenu.Trigger asChild>
                  <button
                    type="button"
                    aria-label={t('nav.switchRepository')}
                    className={cn(
                      'flex w-full cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] px-2 py-2 text-left hover:bg-[var(--surface-hover)]',
                      collapsed && 'justify-center px-0',
                    )}
                  >
                    <FolderGit2 className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
                    {!collapsed && (
                      <>
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-[12px] font-medium text-[var(--text-primary)]">
                            {activeProject ? activeProject.forgeRepoId : t('nav.noRepositories')}
                          </div>
                          <div className="truncate font-mono-tabular text-[12px] text-[var(--text-muted)]">
                            {activeProject
                              ? `${formatEnum('forgeKind', activeProject.forgeKind)} · ${activeProject.defaultBranch}`
                              : t('settings.addRepository')}
                          </div>
                        </div>
                        <ChevronDown className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
                      </>
                    )}
                  </button>
                </DropdownMenu.Trigger>
                <DropdownMenu.Portal>
                  <DropdownMenu.Content
                    align="start"
                    className="z-50 w-[260px] rounded-[var(--radius-md)] border border-[var(--border-default)] bg-[var(--surface-elevated)] p-1.5 shadow-[var(--shadow-popover)]"
                    side="bottom"
                    sideOffset={6}
                  >
                    <div
                      className={cn(
                        'px-2 py-1 text-[12px] font-semibold text-[var(--text-muted)]',
                        !isZh && 'uppercase tracking-[0.04em]',
                      )}
                    >
                      {t('nav.currentRepository')}
                    </div>
                    {projects.length === 0 ? (
                      <div className="px-2 py-2 text-[12px] text-[var(--text-muted)]">
                        {t('nav.noRepositories')}
                      </div>
                    ) : (
                      projects.map((project) => (
                        <DropdownMenu.Item
                          key={project.id}
                          onSelect={() => setActiveProjectId(project.id)}
                          className="flex cursor-pointer items-center justify-between gap-2 rounded-[var(--radius-sm)] px-2 py-1.5 text-[12px] text-[var(--text-primary)] hover:bg-[var(--surface-hover)] focus:outline-none"
                        >
                          <div className="min-w-0">
                            <div className="truncate font-medium">{project.forgeRepoId}</div>
                            <div className="truncate font-mono-tabular text-[12px] text-[var(--text-muted)]">
                              {formatEnum('forgeKind', project.forgeKind)} · {project.defaultBranch}
                            </div>
                          </div>
                          {activeProject?.id === project.id && (
                            <Check className="h-4 w-4 shrink-0 text-[var(--accent-primary-text)]" />
                          )}
                        </DropdownMenu.Item>
                      ))
                    )}
                    <DropdownMenu.Separator className="my-1 h-px bg-[var(--border-subtle)]" />
                    <DropdownMenu.Item
                      onSelect={() => openSettings('repos')}
                      className="flex cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1.5 text-[12px] font-medium text-[var(--accent-primary-text)] hover:bg-[var(--surface-hover)] focus:outline-none"
                    >
                      <Plus className="h-4 w-4" />
                      {t('settings.addRepository')}
                    </DropdownMenu.Item>
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              </DropdownMenu.Root>
            )}
          </div>

          <nav className="flex-1 overflow-y-auto px-2 py-3">
            {settingsMode ? (
              SETTINGS_NAV_GROUPS.map((group) => (
                <div key={group.id} className="mb-3 last:mb-0">
                  {!collapsed && (
                    <div
                      className={cn(
                        'mb-1.5 px-2.5 text-[12px] font-semibold text-[var(--text-muted)]',
                        !isZh && 'uppercase tracking-[0.05em]',
                      )}
                    >
                      {t(group.translationKey)}
                    </div>
                  )}
                  <div className="space-y-0.5">
                    {group.sections.map((section) => {
                      const Icon = settingsSectionIcons[section];
                      const sectionPath = resolveSettingsPath(section);
                      const isActive =
                        location.pathname.replace(/\/+$/, '') === sectionPath;
                      return (
                        <Tooltip.Root key={section}>
                          <Tooltip.Trigger asChild>
                            <NavLink
                              to={sectionPath}
                              className={cn(
                                'flex items-center gap-2.5 rounded-[var(--radius-sm)] px-2.5 py-2 text-[13px] font-medium transition-colors',
                                collapsed && 'justify-center px-0',
                                isActive
                                  ? 'bg-[var(--surface-active)] text-[var(--text-primary)]'
                                  : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]',
                              )}
                            >
                              <Icon className="h-4 w-4 shrink-0" strokeWidth={1.75} />
                              {!collapsed && (
                                <span className="flex-1 truncate">
                                  {t(breadcrumbKeys[section])}
                                </span>
                              )}
                            </NavLink>
                          </Tooltip.Trigger>
                          {collapsed && (
                            <Tooltip.Portal>
                              <Tooltip.Content
                                className="z-50 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-elevated)] px-2.5 py-1 text-[12px] text-[var(--text-primary)] shadow-[var(--shadow-popover)]"
                                side="right"
                                sideOffset={8}
                              >
                                {t(breadcrumbKeys[section])}
                              </Tooltip.Content>
                            </Tooltip.Portal>
                          )}
                        </Tooltip.Root>
                      );
                    })}
                  </div>
                </div>
              ))
            ) : (
              <>
                <div
                  className={cn(
                    'mb-1.5 px-2.5 text-[12px] font-semibold text-[var(--text-muted)]',
                    !isZh && 'uppercase tracking-[0.05em]',
                  )}
                >
                  {collapsed ? '' : t('nav.delivery')}
                </div>
                <div className="space-y-0.5">
                  {PRIMARY_NAV_ITEMS.map((item) => {
                    const Icon = item.icon;
                    const isActive =
                      location.pathname === item.to || location.pathname.startsWith(`${item.to}/`);
                    const count = item.countKey ? counts[item.countKey] : 0;
                    return (
                      <Tooltip.Root key={item.to}>
                        <Tooltip.Trigger asChild>
                          <NavLink
                            to={item.to}
                            className={cn(
                              'flex items-center gap-2.5 rounded-[var(--radius-sm)] px-2.5 py-2 text-[13px] font-medium transition-colors',
                              collapsed && 'justify-center px-0',
                              isActive
                                ? 'bg-[var(--surface-active)] text-[var(--text-primary)]'
                                : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]',
                            )}
                          >
                            <span className="relative shrink-0">
                              <Icon className="h-4 w-4" strokeWidth={1.75} />
                              {collapsed && count > 0 && (
                                <span
                                  className={cn(
                                    'absolute -right-2 -top-2 min-w-[16px] rounded-full border border-[var(--surface-sidebar)] px-1 text-center text-[12px] font-mono-tabular font-semibold leading-[14px]',
                                    item.tone === 'warning'
                                      ? 'bg-[var(--status-warning-bg)] text-[var(--status-warning-fg)]'
                                      : 'bg-[var(--status-info-bg)] text-[var(--status-info-fg)]',
                                  )}
                                >
                                  {count}
                                </span>
                              )}
                            </span>
                            {!collapsed && (
                              <>
                                <span className="flex-1 truncate">{t(item.translationKey)}</span>
                                {count > 0 && (
                                  <span
                                    className={cn(
                                      'rounded-full border px-1.5 py-0.5 text-[12px] font-mono-tabular font-semibold leading-none',
                                      item.tone === 'warning'
                                        ? 'border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] text-[var(--status-warning-fg)]'
                                        : 'border-[var(--status-info-border)] bg-[var(--status-info-bg)] text-[var(--status-info-fg)]',
                                    )}
                                  >
                                    {count}
                                  </span>
                                )}
                              </>
                            )}
                          </NavLink>
                        </Tooltip.Trigger>
                        {collapsed && (
                          <Tooltip.Portal>
                            <Tooltip.Content
                              className="z-50 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-elevated)] px-2.5 py-1 text-[12px] text-[var(--text-primary)] shadow-[var(--shadow-popover)]"
                              side="right"
                              sideOffset={8}
                            >
                              {t(item.translationKey)}
                            </Tooltip.Content>
                          </Tooltip.Portal>
                        )}
                      </Tooltip.Root>
                    );
                  })}
                </div>
              </>
            )}
          </nav>

          <div className="shrink-0 space-y-1.5 border-t border-[var(--border-subtle)] p-2">
            {collapsed && (
              <Tooltip.Root>
                <Tooltip.Trigger asChild>
                  <button
                    type="button"
                    onClick={() => setCollapsed(false)}
                    aria-label={`${t('nav.expandSidebar')} ([)`}
                    className="flex h-8 w-full cursor-pointer items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                  >
                    <PanelLeftOpen className="h-4 w-4" />
                  </button>
                </Tooltip.Trigger>
                <Tooltip.Portal>
                  <Tooltip.Content
                    className="z-50 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-elevated)] px-2.5 py-1 text-[12px] text-[var(--text-primary)] shadow-[var(--shadow-popover)]"
                    side="right"
                    sideOffset={8}
                  >
                    {`${t('nav.expandSidebar')} ([)`}
                  </Tooltip.Content>
                </Tooltip.Portal>
              </Tooltip.Root>
            )}

            <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild>
                <button
                  type="button"
                  aria-label={t('nav.userMenu')}
                  className={cn(
                    'flex w-full cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1.5 text-left transition-colors hover:bg-[var(--surface-hover)]',
                    collapsed && 'justify-center px-0',
                  )}
                >
                  <UserRound className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
                  {!collapsed && (
                    <>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[12px] font-medium text-[var(--text-primary)]">
                          {user?.displayName ?? auth?.subject ?? t('common.loading')}
                        </div>
                        <div className="truncate text-[11px] text-[var(--text-muted)]">
                          {user?.email ?? formatEnum('authMode', accountAuthMode)}
                        </div>
                      </div>
                      <ChevronDown className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
                    </>
                  )}
                </button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content
                  align={collapsed ? 'end' : 'start'}
                  side={collapsed ? 'right' : 'top'}
                  sideOffset={8}
                  className="z-50 w-[270px] rounded-[var(--radius-md)] border border-[var(--border-default)] bg-[var(--surface-elevated)] p-1.5 shadow-[var(--shadow-popover)]"
                >
                  <div className="px-2 py-2">
                    <div className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                      {user?.displayName ?? auth?.subject ?? t('auth.account')}
                    </div>
                    <div className="mt-0.5 truncate text-[12px] text-[var(--text-muted)]">
                      {user?.email ?? t('common.unknown')}
                    </div>
                    <span className="mt-2 inline-flex rounded-[var(--radius-xs)] border border-[var(--accent-primary-border)] bg-[var(--accent-primary-muted)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--accent-primary-text)]">
                      {membershipRole
                        ? formatEnum('memberRole', membershipRole)
                        : formatEnum('authMode', accountAuthMode)}
                    </span>
                  </div>
                  <DropdownMenu.Separator className="my-1 h-px bg-[var(--border-subtle)]" />
                  <DropdownMenu.Item
                    onSelect={() => navigate(resolveSettingsPath('tokens'))}
                    className="flex cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] px-2 py-2 text-[12px] text-[var(--text-secondary)] outline-none hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                  >
                    <KeyRound className="h-4 w-4" />
                    {t('auth.manageTokens')}
                  </DropdownMenu.Item>
                  <DropdownMenu.Item
                    onSelect={() => navigate(resolveSettingsPath('members'))}
                    className="flex cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] px-2 py-2 text-[12px] text-[var(--text-secondary)] outline-none hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                  >
                    <Users className="h-4 w-4" />
                    {t('auth.manageMembers')}
                  </DropdownMenu.Item>
                  <DropdownMenu.Item
                    onSelect={() => navigate(resolveSettingsPath('auth'))}
                    className="flex cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] px-2 py-2 text-[12px] text-[var(--text-secondary)] outline-none hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                  >
                    <Settings className="h-4 w-4" />
                    {t('auth.authenticationSettings')}
                  </DropdownMenu.Item>
                  {accountAuthMode !== 'dev' && (
                    <>
                      <DropdownMenu.Separator className="my-1 h-px bg-[var(--border-subtle)]" />
                      <DropdownMenu.Item
                        onSelect={() => void logout()}
                        className="flex cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] px-2 py-2 text-[12px] text-[var(--status-danger-fg)] outline-none hover:bg-[var(--status-danger-bg)]"
                      >
                        <LogOut className="h-4 w-4" />
                        {t('auth.signOut')}
                      </DropdownMenu.Item>
                    </>
                  )}
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>

            {!settingsMode && (
              <Tooltip.Root>
                <Tooltip.Trigger asChild>
                  <NavLink
                    to={resolveSettingsPath('general')}
                    aria-label={t('nav.settings')}
                    className={cn(
                      'flex w-full items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1.5 text-[12px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]',
                      collapsed && 'justify-center px-0',
                    )}
                  >
                    <Settings className="h-4 w-4 shrink-0" />
                    {!collapsed && <span>{t('nav.settings')}</span>}
                  </NavLink>
                </Tooltip.Trigger>
                {collapsed && (
                  <Tooltip.Portal>
                    <Tooltip.Content
                      className="z-50 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-elevated)] px-2.5 py-1 text-[12px] text-[var(--text-primary)] shadow-[var(--shadow-popover)]"
                      side="right"
                      sideOffset={8}
                    >
                      {t('nav.settings')}
                    </Tooltip.Content>
                  </Tooltip.Portal>
                )}
              </Tooltip.Root>
            )}

            <Tooltip.Root>
              <Tooltip.Trigger asChild>
                <button
                  type="button"
                  onClick={toggleLocale}
                  aria-label={isZh ? t('common.switchToEnglish') : t('common.switchToChinese')}
                  className={cn(
                    'flex h-8 w-full cursor-pointer items-center gap-1.5 rounded-[var(--radius-sm)] px-2 text-[12px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]',
                    collapsed && 'justify-center px-0',
                  )}
                >
                  {!collapsed && <Languages className="h-4 w-4 shrink-0" />}
                  <span
                    className={cn(
                      'whitespace-nowrap leading-none',
                      collapsed &&
                        'inline-flex h-6 min-w-7 items-center justify-center rounded-[var(--radius-xs)] border border-[var(--border-default)] bg-[var(--surface-recessed)] px-1 text-[11px]',
                    )}
                  >
                    {collapsed ? formatCollapsedLocaleBadge(locale) : '中文 / EN'}
                  </span>
                </button>
              </Tooltip.Trigger>
              {collapsed && (
                <Tooltip.Portal>
                  <Tooltip.Content
                    className="z-50 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-elevated)] px-2.5 py-1 text-[12px] text-[var(--text-primary)] shadow-[var(--shadow-popover)]"
                    side="right"
                    sideOffset={8}
                  >
                    {isZh ? t('common.switchToEnglish') : t('common.switchToChinese')}
                  </Tooltip.Content>
                </Tooltip.Portal>
              )}
            </Tooltip.Root>
          </div>
        </aside>

        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <header className="flex h-12 shrink-0 items-center justify-between gap-4 border-b border-[var(--border-subtle)] bg-[var(--surface-sidebar)] px-5">
            <div className="flex min-w-0 items-center gap-2 text-[13px]">
              <span className="hidden truncate text-[var(--text-muted)] sm:inline">
                {breadcrumbPrefix.kind === 'translation'
                  ? t(breadcrumbPrefix.key)
                  : breadcrumbPrefix.text}
              </span>
              <span className="hidden text-[var(--text-muted)] sm:inline">/</span>
              <span className="truncate font-semibold text-[var(--text-primary)]">
                {t(getBreadcrumbKey(location.pathname))}
              </span>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={() => setCommandOpen(true)}
                className="flex h-8 cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-recessed)] px-2.5 text-[12px] text-[var(--text-muted)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
              >
                <Search className="h-4 w-4" />
                <span className="hidden md:inline">{t('common.search')}</span>
                <kbd className="rounded-[var(--radius-xs)] border border-[var(--border-subtle)] bg-[var(--surface-elevated)] px-1 text-[12px] font-mono-tabular">
                  ⌘K
                </kbd>
              </button>

              <button
                type="button"
                onClick={() => setShortcutsOpen(true)}
                title={isZh ? '键盘快捷键 (?)' : 'Keyboard Shortcuts (?)'}
                aria-label={isZh ? '键盘快捷键' : 'Keyboard Shortcuts'}
                className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-elevated)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
              >
                <Keyboard className="h-4 w-4" />
              </button>

              <Tooltip.Root>
                <Tooltip.Trigger asChild>
                  <button
                    type="button"
                    onClick={cycleTheme}
                    aria-label={t('command.toggleTheme')}
                    className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-elevated)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                  >
                    {theme === 'light' ? (
                      <Sun className="h-4 w-4" />
                    ) : theme === 'oled' ? (
                      <Monitor className="h-4 w-4" />
                    ) : (
                      <Moon className="h-4 w-4" />
                    )}
                  </button>
                </Tooltip.Trigger>
                <Tooltip.Portal>
                  <Tooltip.Content
                    className="z-50 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-elevated)] px-2.5 py-1 text-[12px] text-[var(--text-primary)] shadow-[var(--shadow-popover)]"
                    side="bottom"
                    sideOffset={8}
                  >
                    {t('command.toggleTheme')}
                  </Tooltip.Content>
                </Tooltip.Portal>
              </Tooltip.Root>
            </div>
          </header>

          <main
            className={cn(
              'flex-1 bg-[var(--surface-canvas)]',
              location.pathname === '/products' || location.pathname.startsWith('/products/')
                ? 'overflow-hidden'
                : 'overflow-y-auto',
            )}
          >
            <Outlet />
          </main>
        </div>
      </div>

      <CommandPalette onOpenShortcuts={() => setShortcutsOpen(true)} />
      <KeyboardShortcutsModal open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
    </Tooltip.Provider>
  );
}
