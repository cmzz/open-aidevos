import React, { useEffect, useState } from 'react';
import { Command } from 'cmdk';
import * as Dialog from '@radix-ui/react-dialog';
import { useNavigate } from 'react-router-dom';
import {
  Activity,
  BookOpen,
  Boxes,
  FileCode2,
  FileText,
  FolderGit2,
  GitPullRequest,
  Inbox,
  Keyboard,
  Languages,
  Layers,
  Moon,
  Network,
  Search,
  Settings,
  Sun,
  Workflow,
} from 'lucide-react';
import type { TranslationKey } from '../../lib/i18n';
import { useI18n } from '../../lib/i18n';
import { useTheme } from '../../lib/theme';
import { resolveSettingsPath, useWorkspace } from '../../lib/workspace';
import { BrandMark } from '../ui/BrandMark';

interface PrimaryNavItem {
  to: string;
  translationKey: TranslationKey;
  icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
  countKey?: 'awaitingReview' | 'active';
  tone?: 'info' | 'warning';
  shortcut?: string[];
}

export const PRIMARY_NAV_ITEMS: readonly PrimaryNavItem[] = [
  {
    to: '/inbox',
    translationKey: 'nav.inbox',
    icon: Inbox,
    countKey: 'awaitingReview',
    tone: 'warning',
    shortcut: ['G', 'I'],
  },
  { to: '/products', translationKey: 'nav.products', icon: Boxes, shortcut: ['G', 'P'] },
  { to: '/plans', translationKey: 'nav.plans', icon: Network, shortcut: ['G', 'L'] },
  { to: '/specs', translationKey: 'nav.specs', icon: FileCode2, shortcut: ['G', 'S'] },
  {
    to: '/runs',
    translationKey: 'nav.runs',
    icon: Activity,
    countKey: 'active',
    tone: 'info',
    shortcut: ['G', 'R'],
  },
];

interface QuickRequirementItem {
  id: string;
  slug: string;
  notes: string;
  latestVersionLabel: string | null;
  status: string;
}

export function CommandPalette({
  onOpenShortcuts,
}: {
  onOpenShortcuts?: () => void;
} = {}): React.ReactElement {
  const {
    commandOpen,
    setCommandOpen,
    projects,
    runs,
    setActiveProjectId,
    openSettings,
  } = useWorkspace();
  const { setTheme } = useTheme();
  const { formatEnum, isZh, t, toggleLocale } = useI18n();
  const navigate = useNavigate();
  const [requirements, setRequirements] = useState<QuickRequirementItem[]>([]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setCommandOpen(!commandOpen);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [commandOpen, setCommandOpen]);

  useEffect(() => {
    if (!commandOpen) return;
    let cancelled = false;
    fetch('/api/v1/requirements', { credentials: 'include' })
      .then((res) => (res.ok ? res.json() : { requirements: [] }))
      .then((data: { requirements?: QuickRequirementItem[] }) => {
        if (!cancelled && Array.isArray(data.requirements)) {
          setRequirements(data.requirements.slice(0, 12));
        }
      })
      .catch(() => {
        // Ignore transient network errors in command palette
      });
    return () => {
      cancelled = true;
    };
  }, [commandOpen]);

  const go = (to: string): void => {
    setCommandOpen(false);
    navigate(to);
  };

  return (
    <Dialog.Root open={commandOpen} onOpenChange={setCommandOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-[var(--backdrop-overlay)] backdrop-blur-[2px]" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed left-1/2 top-[16%] z-50 w-[calc(100vw-2rem)] max-w-[580px] -translate-x-1/2 overflow-hidden rounded-[var(--radius-lg)] border border-[var(--border-default)] bg-[var(--surface-elevated)] shadow-[var(--shadow-popover)] focus:outline-none"
        >
          <Dialog.Title className="sr-only">{t('nav.commandPalette')}</Dialog.Title>
          <Command label={t('nav.commandPalette')}>
            <div className="flex items-center gap-2.5 border-b border-[var(--border-subtle)] px-3.5 py-2.5">
              <BrandMark size={24} />
              <Search className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
              <Command.Input
                placeholder={
                  isZh
                    ? '搜索页面、需求包、执行记录、代码仓或快捷操作...'
                    : t('command.searchRun')
                }
                className="w-full bg-transparent text-[13.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
              />
              <kbd className="rounded-[var(--radius-xs)] border border-[var(--border-default)] bg-[var(--surface-recessed)] px-1.5 py-0.5 text-[11px] font-mono-tabular text-[var(--text-muted)]">
                ESC
              </kbd>
            </div>
            <Command.List className="max-h-[440px] overflow-y-auto p-2">
              <Command.Empty className="py-8 text-center text-[13px] text-[var(--text-muted)]">
                {t('command.noResults')}
              </Command.Empty>

              <Command.Group heading={t('command.navigation')}>
                {PRIMARY_NAV_ITEMS.map((item) => {
                  const Icon = item.icon;
                  return (
                    <Command.Item
                      key={item.to}
                      value={`${item.to} ${t(item.translationKey)}`}
                      onSelect={() => go(item.to)}
                    >
                      <span className="flex items-center gap-2 text-[13px]">
                        <Icon className="h-4 w-4 text-[var(--text-muted)]" />
                        {t(item.translationKey)}
                      </span>
                      <span className="flex items-center gap-1">
                        {item.shortcut?.map((k) => (
                          <kbd
                            key={k}
                            className="rounded border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--text-muted)]"
                          >
                            {k}
                          </kbd>
                        ))}
                      </span>
                    </Command.Item>
                  );
                })}
              </Command.Group>

              {requirements.length > 0 && (
                <Command.Group heading={isZh ? '需求知识库' : 'Requirements'}>
                  {requirements.map((req) => (
                    <Command.Item
                      key={req.id}
                      value={`requirement 需求 ${req.slug} ${req.notes} ${req.latestVersionLabel ?? ''}`}
                      onSelect={() => go(`/products?slug=${encodeURIComponent(req.slug)}`)}
                    >
                      <span className="flex min-w-0 items-center gap-2 text-[13px]">
                        <FileText className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
                        <span className="truncate">{req.notes || req.slug}</span>
                      </span>
                      <span className="shrink-0 font-mono text-[11.5px] text-[var(--text-muted)]">
                        {req.latestVersionLabel ?? 'draft'}
                      </span>
                    </Command.Item>
                  ))}
                </Command.Group>
              )}

              <Command.Group heading={isZh ? '快速操作' : 'Quick Actions'}>
                <Command.Item
                  value="topology 多仓拓扑 波次"
                  onSelect={() => go('/products?tab=topology')}
                >
                  <span className="flex items-center gap-2 text-[13px]">
                    <Layers className="h-4 w-4 text-[var(--text-muted)]" />
                    {isZh ? '查看多仓产品拓扑与波次' : 'Open Product Topology'}
                  </span>
                </Command.Item>
                <Command.Item
                  value="skill guide 接入指南"
                  onSelect={() => go('/products?tab=guide')}
                >
                  <span className="flex items-center gap-2 text-[13px]">
                    <BookOpen className="h-4 w-4 text-[var(--text-muted)]" />
                    {isZh ? '打开 Product Delivery Skill 接入指南' : 'Open Skill Integration Guide'}
                  </span>
                </Command.Item>
                {onOpenShortcuts && (
                  <Command.Item
                    value="keyboard shortcuts 快捷键 速查"
                    onSelect={() => {
                      setCommandOpen(false);
                      onOpenShortcuts();
                    }}
                  >
                    <span className="flex items-center gap-2 text-[13px]">
                      <Keyboard className="h-4 w-4 text-[var(--text-muted)]" />
                      {isZh ? '查看键盘快捷键速查表' : 'View Keyboard Shortcuts'}
                    </span>
                    <kbd className="rounded border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--text-muted)]">
                      ?
                    </kbd>
                  </Command.Item>
                )}
              </Command.Group>

              {runs.length > 0 && (
                <Command.Group heading={t('command.recentRuns')}>
                  {runs.slice(0, 6).map((run) => (
                    <Command.Item
                      key={run.id}
                      value={`run ${run.specChangeKey} ${run.id} ${run.state}`}
                      onSelect={() => go(`/runs/${run.id}/g/${run.generation}`)}
                    >
                      <span className="flex min-w-0 items-center gap-2 text-[13px]">
                        <GitPullRequest className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
                        <span className="truncate font-mono-tabular">{run.specChangeKey}</span>
                      </span>
                      <span className="shrink-0 font-mono-tabular text-[11.5px] text-[var(--text-muted)]">
                        {t('runs.generationLabel', { generation: run.generation })} ·{' '}
                        {formatEnum('runState', run.state)}
                      </span>
                    </Command.Item>
                  ))}
                </Command.Group>
              )}

              {projects.length > 0 && (
                <Command.Group heading={t('command.switchRepository')}>
                  {projects.map((project) => (
                    <Command.Item
                      key={project.id}
                      value={`repo ${project.forgeRepoId} ${project.forgeInstance}`}
                      onSelect={() => {
                        setActiveProjectId(project.id);
                        setCommandOpen(false);
                      }}
                    >
                      <span className="flex min-w-0 items-center gap-2 text-[13px]">
                        <FolderGit2 className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
                        <span className="truncate">{project.forgeRepoId}</span>
                      </span>
                      <span className="text-[11.5px] text-[var(--text-muted)]">
                        {formatEnum('forgeKind', project.forgeKind)}
                      </span>
                    </Command.Item>
                  ))}
                </Command.Group>
              )}

              <Command.Group heading={t('command.preferences')}>
                <Command.Item
                  value="theme obsidian dark"
                  onSelect={() => {
                    setTheme('dark');
                    setCommandOpen(false);
                  }}
                >
                  <span className="flex items-center gap-2 text-[13px]">
                    <Moon className="h-4 w-4 text-[var(--text-muted)]" />
                    {t('common.theme')}: Obsidian Dark
                  </span>
                </Command.Item>
                <Command.Item
                  value="theme paper light"
                  onSelect={() => {
                    setTheme('light');
                    setCommandOpen(false);
                  }}
                >
                  <span className="flex items-center gap-2 text-[13px]">
                    <Sun className="h-4 w-4 text-[var(--text-muted)]" />
                    {t('common.theme')}: Paper Light
                  </span>
                </Command.Item>
                <Command.Item
                  value="theme oled"
                  onSelect={() => {
                    setTheme('oled');
                    setCommandOpen(false);
                  }}
                >
                  <span className="flex items-center gap-2 text-[13px]">
                    <Moon className="h-4 w-4 text-[var(--text-muted)]" />
                    {t('common.theme')}: OLED
                  </span>
                </Command.Item>
                <Command.Item
                  value={`${t('command.toggleLocale')} chinese english`}
                  onSelect={() => {
                    toggleLocale();
                    setCommandOpen(false);
                  }}
                >
                  <span className="flex items-center gap-2 text-[13px]">
                    <Languages className="h-4 w-4 text-[var(--text-muted)]" />
                    {t('command.toggleLocale')} · 中文 / EN
                  </span>
                </Command.Item>
                <Command.Item
                  value={`${t('command.openTemplates')} settings templates`}
                  onSelect={() => go(resolveSettingsPath('templates'))}
                >
                  <span className="flex items-center gap-2 text-[13px]">
                    <Workflow className="h-4 w-4 text-[var(--text-muted)]" />
                    {t('command.openTemplates')}
                  </span>
                  <span className="text-[11.5px] text-[var(--text-muted)]">
                    {resolveSettingsPath('templates')}
                  </span>
                </Command.Item>
                <Command.Item
                  value={`${t('command.openSettings')} settings`}
                  onSelect={() => {
                    setCommandOpen(false);
                    openSettings('general');
                  }}
                >
                  <span className="flex items-center gap-2 text-[13px]">
                    <Settings className="h-4 w-4 text-[var(--text-muted)]" />
                    {t('command.openSettings')}
                  </span>
                  <span className="flex items-center gap-1">
                    <kbd className="rounded border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--text-muted)]">
                      G
                    </kbd>
                    <kbd className="rounded border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--text-muted)]">
                      ,
                    </kbd>
                  </span>
                </Command.Item>
              </Command.Group>
            </Command.List>
          </Command>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
