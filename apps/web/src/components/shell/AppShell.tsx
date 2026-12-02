import React, { useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import * as Tooltip from '@radix-ui/react-tooltip';
import {
  Activity,
  Check,
  CheckSquare,
  ChevronDown,
  FileCode2,
  FolderGit2,
  Gauge,
  Layers,
  Monitor,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
  Settings,
  ShieldCheck,
  Sun,
  Workflow,
} from 'lucide-react';
import { useAuth } from '../../lib/auth';
import { cn } from '../../lib/cn';
import { useTheme } from '../../lib/theme';
import { useWorkspace } from '../../lib/workspace';
import { CommandPalette } from './CommandPalette';
import { SettingsModal } from './SettingsModal';

function getBreadcrumb(pathname: string): string {
  if (pathname.startsWith('/fleet')) return 'Fleet Tower';
  if (pathname.startsWith('/reviews')) return 'Review Queue';
  if (pathname.startsWith('/specs')) return 'OpenSpecs & Batch Dispatch';
  if (pathname.startsWith('/issues')) return 'Issue Intake Pipeline';
  if (pathname.startsWith('/templates')) return 'SOP Templates';
  if (pathname.startsWith('/capacity')) return 'Capacity & Resource Locks';
  if (pathname.startsWith('/runs/')) return 'Run Workbench';
  return 'Console';
}

export function AppShell(): React.ReactElement {
  const { auth } = useAuth();
  const { theme, cycleTheme } = useTheme();
  const {
    projects,
    activeProject,
    setActiveProjectId,
    runs,
    sseConnected,
    openSettings,
    setCommandOpen,
  } = useWorkspace();
  const location = useLocation();
  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === '[' &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !(event.target instanceof HTMLInputElement) &&
        !(event.target instanceof HTMLTextAreaElement) &&
        !(event.target instanceof HTMLSelectElement)
      ) {
        event.preventDefault();
        setCollapsed((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const awaitingCount = runs.filter((r) => r.state === 'awaiting_review').length;
  const runningCount = runs.filter(
    (r) => r.state === 'queued' || r.state === 'running' || r.state === 'publishing',
  ).length;

  const deliveryNav = [
    { to: '/fleet', label: 'Fleet', icon: Activity, count: runningCount > 0 ? runningCount : undefined, tone: 'info' as const },
    {
      to: '/reviews',
      label: 'Review Queue',
      icon: CheckSquare,
      count: awaitingCount > 0 ? awaitingCount : undefined,
      tone: 'warning' as const,
    },
    { to: '/specs', label: 'Specs', icon: FileCode2 },
    { to: '/issues', label: 'Issues', icon: Layers },
  ];

  const governanceNav = [
    { to: '/templates', label: 'Templates', icon: Workflow },
    { to: '/capacity', label: 'Capacity & Locks', icon: Gauge },
  ];

  return (
    <Tooltip.Provider delayDuration={250}>
      <div className="flex h-screen w-screen overflow-hidden bg-[var(--surface-canvas)] text-[var(--text-primary)]">
        {/* Left Collapsible Sidebar */}
        <aside
          className={cn(
            'flex flex-col shrink-0 bg-[var(--surface-sidebar)] border-r border-[var(--border-subtle)] transition-[width] duration-[180ms] ease-[var(--ease-standard)]',
            collapsed ? 'w-[60px]' : 'w-[244px]',
          )}
        >
          {/* Brand Header */}
          <div className="flex h-12 items-center justify-between px-3 border-b border-[var(--border-subtle)] shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--radius-sm)] bg-[var(--accent-primary-muted)] border border-[var(--accent-primary-border)] text-[var(--accent-primary-text)]">
                <ShieldCheck className="h-4 w-4" strokeWidth={1.9} />
              </div>
              {!collapsed && (
                <div className="min-w-0">
                  <div className="text-[13.5px] font-semibold tracking-[-0.01em] text-[var(--text-primary)] leading-tight truncate">
                    aidevos-open
                  </div>
                  <div className="text-[10.5px] text-[var(--text-muted)] leading-tight truncate">
                    Delivery Engine
                  </div>
                </div>
              )}
            </div>
            {!collapsed && (
              <button
                type="button"
                onClick={() => setCollapsed(true)}
                title="Collapse sidebar ([)"
                className="inline-flex h-6 w-6 items-center justify-center rounded-[var(--radius-xs)] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <PanelLeftClose className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {/* Repository Switcher */}
          <div className="p-2.5 border-b border-[var(--border-subtle)] shrink-0">
            <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild>
                <button
                  type="button"
                  title={activeProject ? `${activeProject.forgeRepoId} (${activeProject.defaultBranch})` : 'Select repository'}
                  className={cn(
                    'flex w-full items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-recessed)] px-2.5 py-1.5 text-left hover:bg-[var(--surface-hover)] cursor-pointer transition-colors',
                    collapsed && 'justify-center px-0',
                  )}
                >
                  <FolderGit2 className="h-3.5 w-3.5 text-[var(--text-secondary)] shrink-0" />
                  {!collapsed && (
                    <>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[12.5px] font-medium text-[var(--text-primary)]">
                          {activeProject ? activeProject.forgeRepoId : 'No repository'}
                        </div>
                        <div className="truncate text-[11px] font-mono-tabular text-[var(--text-muted)]">
                          {activeProject
                            ? `${activeProject.forgeKind} · ${activeProject.defaultBranch}`
                            : 'Register a Git repo'}
                        </div>
                      </div>
                      <ChevronDown className="h-3.5 w-3.5 text-[var(--text-muted)] shrink-0" />
                    </>
                  )}
                </button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content
                  side="bottom"
                  align="start"
                  sideOffset={6}
                  className="z-50 w-[260px] rounded-[var(--radius-md)] bg-[var(--surface-elevated)] border border-[var(--border-default)] p-1.5 shadow-[var(--shadow-popover)]"
                >
                  <div className="px-2 py-1 text-[10.5px] font-semibold uppercase tracking-[0.04em] text-[var(--text-muted)]">
                    Git Repositories
                  </div>
                  {projects.length === 0 ? (
                    <div className="px-2 py-2 text-[12px] text-[var(--text-muted)]">No repositories registered</div>
                  ) : (
                    projects.map((p) => (
                      <DropdownMenu.Item
                        key={p.id}
                        onSelect={() => setActiveProjectId(p.id)}
                        className="flex items-center justify-between gap-2 rounded-[var(--radius-sm)] px-2 py-1.5 text-[12.5px] text-[var(--text-primary)] hover:bg-[var(--surface-hover)] cursor-pointer focus:outline-none"
                      >
                        <div className="min-w-0">
                          <div className="truncate font-medium">{p.forgeRepoId}</div>
                          <div className="truncate text-[11px] font-mono-tabular text-[var(--text-muted)]">
                            {p.forgeKind}://{p.forgeInstance} · {p.defaultBranch}
                          </div>
                        </div>
                        {activeProject?.id === p.id && (
                          <Check className="h-3.5 w-3.5 text-[var(--accent-primary-text)] shrink-0" />
                        )}
                      </DropdownMenu.Item>
                    ))
                  )}
                  <DropdownMenu.Separator className="my-1 h-px bg-[var(--border-subtle)]" />
                  <DropdownMenu.Item
                    onSelect={() => openSettings('repos')}
                    className="flex items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1.5 text-[12.5px] font-medium text-[var(--accent-primary-text)] hover:bg-[var(--surface-hover)] cursor-pointer focus:outline-none"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Register Repository...
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          </div>

          {/* Primary Navigation */}
          <nav className="flex-1 overflow-y-auto px-2 py-3 space-y-5">
            <div>
              {!collapsed && (
                <div className="px-2.5 mb-1.5 text-[10.5px] font-semibold uppercase tracking-[0.05em] text-[var(--text-muted)]">
                  Delivery
                </div>
              )}
              <div className="space-y-0.5">
                {deliveryNav.map((item) => {
                  const Icon = item.icon;
                  const isActive = location.pathname === item.to || location.pathname.startsWith(`${item.to}/`);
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
                          <Icon className="h-4 w-4 shrink-0" strokeWidth={1.75} />
                          {!collapsed && (
                            <>
                              <span className="flex-1 truncate">{item.label}</span>
                              {item.count !== undefined && (
                                <span
                                  className={cn(
                                    'rounded-full px-1.5 py-0.5 text-[11px] font-mono-tabular font-semibold leading-none',
                                    item.tone === 'warning'
                                      ? 'bg-[var(--status-warning-bg)] text-[var(--status-warning-fg)] border border-[var(--status-warning-border)]'
                                      : 'bg-[var(--status-info-bg)] text-[var(--status-info-fg)] border border-[var(--status-info-border)]',
                                  )}
                                >
                                  {item.count}
                                </span>
                              )}
                            </>
                          )}
                        </NavLink>
                      </Tooltip.Trigger>
                      {collapsed && (
                        <Tooltip.Portal>
                          <Tooltip.Content
                            side="right"
                            sideOffset={8}
                            className="z-50 rounded-[var(--radius-sm)] bg-[var(--surface-elevated)] border border-[var(--border-default)] px-2.5 py-1 text-[12px] text-[var(--text-primary)] shadow-[var(--shadow-popover)]"
                          >
                            {item.label}
                          </Tooltip.Content>
                        </Tooltip.Portal>
                      )}
                    </Tooltip.Root>
                  );
                })}
              </div>
            </div>

            <div>
              {!collapsed && (
                <div className="px-2.5 mb-1.5 text-[10.5px] font-semibold uppercase tracking-[0.05em] text-[var(--text-muted)]">
                  Governance
                </div>
              )}
              <div className="space-y-0.5">
                {governanceNav.map((item) => {
                  const Icon = item.icon;
                  const isActive = location.pathname === item.to || location.pathname.startsWith(`${item.to}/`);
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
                          <Icon className="h-4 w-4 shrink-0" strokeWidth={1.75} />
                          {!collapsed && <span className="truncate">{item.label}</span>}
                        </NavLink>
                      </Tooltip.Trigger>
                      {collapsed && (
                        <Tooltip.Portal>
                          <Tooltip.Content
                            side="right"
                            sideOffset={8}
                            className="z-50 rounded-[var(--radius-sm)] bg-[var(--surface-elevated)] border border-[var(--border-default)] px-2.5 py-1 text-[12px] text-[var(--text-primary)] shadow-[var(--shadow-popover)]"
                          >
                            {item.label}
                          </Tooltip.Content>
                        </Tooltip.Portal>
                      )}
                    </Tooltip.Root>
                  );
                })}
              </div>
            </div>
          </nav>

          {/* Sidebar Footer: Live Telemetry + Identity/Settings */}
          <div className="border-t border-[var(--border-subtle)] p-2.5 space-y-1.5 shrink-0">
            {collapsed && (
              <button
                type="button"
                onClick={() => setCollapsed(false)}
                title="Expand sidebar ([)"
                className="flex w-full h-8 items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <PanelLeftOpen className="h-4 w-4" />
              </button>
            )}
            <button
              type="button"
              onClick={() => openSettings('auth')}
              className={cn(
                'flex w-full items-center gap-2.5 rounded-[var(--radius-sm)] px-2 py-1.5 hover:bg-[var(--surface-hover)] cursor-pointer transition-colors text-left',
                collapsed && 'justify-center px-0',
              )}
            >
              <span
                className={cn(
                  'h-2 w-2 rounded-full shrink-0',
                  sseConnected ? 'bg-[var(--status-success-fg)]' : 'bg-[var(--status-warning-fg)] animate-pulse',
                )}
                title={sseConnected ? 'SSE Live Connected' : 'SSE Reconnecting'}
              />
              {!collapsed && (
                <>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[12px] font-medium text-[var(--text-primary)]">
                      {auth?.subject ?? 'connecting...'}
                    </div>
                    <div className="truncate text-[10.5px] font-mono-tabular text-[var(--text-muted)]">
                      {(auth?.authMode ?? 'dev').toUpperCase()} · {sseConnected ? 'LIVE SSE' : 'POLLING'}
                    </div>
                  </div>
                  <Settings className="h-3.5 w-3.5 text-[var(--text-muted)] shrink-0" />
                </>
              )}
            </button>
          </div>
        </aside>

        {/* Main Viewport Column */}
        <div className="flex flex-1 flex-col min-w-0 overflow-hidden">
          {/* Top Context Bar (48px) */}
          <header className="flex h-12 shrink-0 items-center justify-between gap-4 border-b border-[var(--border-subtle)] bg-[var(--surface-sidebar)] px-5">
            <div className="flex items-center gap-2 min-w-0 text-[13px]">
              <span className="text-[var(--text-muted)] truncate hidden sm:inline">
                {activeProject ? activeProject.forgeRepoId : 'Workspace'}
              </span>
              <span className="text-[var(--text-muted)] hidden sm:inline">/</span>
              <span className="font-semibold text-[var(--text-primary)] truncate">
                {getBreadcrumb(location.pathname)}
              </span>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setCommandOpen(true)}
                className="flex h-7 items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-recessed)] px-2.5 text-[12px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:border-[var(--border-strong)] cursor-pointer transition-colors"
              >
                <Search className="h-3.5 w-3.5" />
                <span className="hidden md:inline">Search or jump...</span>
                <kbd className="rounded-[var(--radius-xs)] border border-[var(--border-subtle)] bg-[var(--surface-elevated)] px-1 text-[10.5px] font-mono-tabular">
                  ⌘K
                </kbd>
              </button>

              <button
                type="button"
                onClick={cycleTheme}
                title={`Theme: ${theme} (click to switch)`}
                className="inline-flex h-7 w-7 items-center justify-center rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--surface-hover)] cursor-pointer transition-colors"
              >
                {theme === 'light' ? (
                  <Sun className="h-3.5 w-3.5" />
                ) : theme === 'oled' ? (
                  <Monitor className="h-3.5 w-3.5" />
                ) : (
                  <Moon className="h-3.5 w-3.5" />
                )}
              </button>
            </div>
          </header>

          {/* Main Stage */}
          <main className="flex-1 overflow-y-auto bg-[var(--surface-canvas)]">
            <Outlet />
          </main>
        </div>
      </div>

      <CommandPalette />
      <SettingsModal />
    </Tooltip.Provider>
  );
}
