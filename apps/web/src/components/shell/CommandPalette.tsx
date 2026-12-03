import React, { useEffect } from 'react';
import { Command } from 'cmdk';
import * as Dialog from '@radix-ui/react-dialog';
import { useNavigate } from 'react-router-dom';
import {
  Activity,
  Boxes,
  FileCode2,
  FolderGit2,
  GitPullRequest,
  Inbox,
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
}

export const PRIMARY_NAV_ITEMS: readonly PrimaryNavItem[] = [
  {
    to: '/inbox',
    translationKey: 'nav.inbox',
    icon: Inbox,
    countKey: 'awaitingReview',
    tone: 'warning',
  },
  { to: '/products', translationKey: 'nav.products', icon: Boxes },
  { to: '/plans', translationKey: 'nav.plans', icon: Network },
  { to: '/specs', translationKey: 'nav.specs', icon: FileCode2 },
  {
    to: '/runs',
    translationKey: 'nav.runs',
    icon: Activity,
    countKey: 'active',
    tone: 'info',
  },
];

export function CommandPalette(): React.ReactElement {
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
          className="fixed left-1/2 top-[18%] z-50 w-[calc(100vw-2rem)] max-w-[560px] -translate-x-1/2 overflow-hidden rounded-[var(--radius-lg)] border border-[var(--border-default)] bg-[var(--surface-elevated)] shadow-[var(--shadow-popover)] focus:outline-none"
        >
          <Dialog.Title className="sr-only">{t('nav.commandPalette')}</Dialog.Title>
          <Command label={t('nav.commandPalette')}>
            <div className="flex items-center gap-2.5 border-b border-[var(--border-subtle)] px-3.5 py-2.5">
              <BrandMark size={24} />
              <Search className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
              <Command.Input
                placeholder={t('command.searchRun')}
                className="w-full bg-transparent text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
              />
              <kbd className="rounded-[var(--radius-xs)] border border-[var(--border-default)] bg-[var(--surface-recessed)] px-1.5 py-0.5 text-[12px] font-mono-tabular text-[var(--text-muted)]">
                ESC
              </kbd>
            </div>
            <Command.List className="max-h-[420px] overflow-y-auto p-2">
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
                      <span className="flex items-center gap-2 text-[13.5px]">
                        <Icon className="h-4 w-4" />
                        {t(item.translationKey)}
                      </span>
                      <span className="text-[12px] text-[var(--text-muted)]">{item.to}</span>
                    </Command.Item>
                  );
                })}
              </Command.Group>

              {runs.length > 0 && (
                <Command.Group heading={t('command.recentRuns')}>
                  {runs.slice(0, 8).map((run) => (
                    <Command.Item
                      key={run.id}
                      value={`run ${run.specChangeKey} ${run.id} ${run.state}`}
                      onSelect={() => go(`/runs/${run.id}/g/${run.generation}`)}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <GitPullRequest className="h-4 w-4 shrink-0" />
                        <span className="truncate font-mono-tabular">{run.specChangeKey}</span>
                      </span>
                      <span className="shrink-0 font-mono-tabular text-[12px] text-[var(--text-muted)]">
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
                      <span className="flex min-w-0 items-center gap-2">
                        <FolderGit2 className="h-4 w-4 shrink-0" />
                        <span className="truncate">{project.forgeRepoId}</span>
                      </span>
                      <span className="text-[12px] text-[var(--text-muted)]">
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
                  <span className="flex items-center gap-2 text-[13.5px]">
                    <Moon className="h-4 w-4" />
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
                  <span className="flex items-center gap-2 text-[13.5px]">
                    <Sun className="h-4 w-4" />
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
                  <span className="flex items-center gap-2 text-[13.5px]">
                    <Moon className="h-4 w-4" />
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
                  <span className="flex items-center gap-2 text-[13.5px]">
                    <Languages className="h-4 w-4" />
                    {t('command.toggleLocale')} · 中文 / EN
                  </span>
                </Command.Item>
                <Command.Item
                  value={`${t('command.openTemplates')} settings templates`}
                  onSelect={() => go(resolveSettingsPath('templates'))}
                >
                  <span className="flex items-center gap-2 text-[13.5px]">
                    <Workflow className="h-4 w-4" />
                    {t('command.openTemplates')}
                  </span>
                  <span className="text-[12px] text-[var(--text-muted)]">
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
                  <span className="flex items-center gap-2 text-[13.5px]">
                    <Settings className="h-4 w-4" />
                    {t('command.openSettings')}
                  </span>
                  <span className="text-[12px] text-[var(--text-muted)]">
                    {resolveSettingsPath('general')}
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
