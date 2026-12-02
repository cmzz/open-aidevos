import React, { useEffect } from 'react';
import { Command } from 'cmdk';
import * as Dialog from '@radix-ui/react-dialog';
import { useNavigate } from 'react-router-dom';
import {
  Activity,
  CheckSquare,
  FileCode2,
  FolderGit2,
  Gauge,
  GitPullRequest,
  Layers,
  Moon,
  Search,
  Settings,
  Sun,
  Workflow,
} from 'lucide-react';
import { useTheme } from '../../lib/theme';
import { useWorkspace } from '../../lib/workspace';

export function CommandPalette(): React.ReactElement {
  const { commandOpen, setCommandOpen, projects, runs, setActiveProjectId, openSettings } = useWorkspace();
  const { setTheme } = useTheme();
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

  const go = (to: string) => {
    setCommandOpen(false);
    navigate(to);
  };

  return (
    <Dialog.Root open={commandOpen} onOpenChange={setCommandOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-[var(--backdrop-overlay)] backdrop-blur-[2px]" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed left-1/2 top-[18%] z-50 w-[calc(100vw-2rem)] max-w-[560px] -translate-x-1/2 rounded-[var(--radius-lg)] bg-[var(--surface-elevated)] border border-[var(--border-default)] shadow-[var(--shadow-popover)] overflow-hidden focus:outline-none"
        >
          <Dialog.Title className="sr-only">Command Palette</Dialog.Title>
          <Command label="Global Command Menu">
            <div className="flex items-center gap-2.5 border-b border-[var(--border-subtle)] px-3.5 py-2.5">
              <Search className="h-4 w-4 text-[var(--text-muted)] shrink-0" />
              <Command.Input
                placeholder="Jump to runs, specs, repositories, or actions..."
                className="w-full bg-transparent text-[13.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
              />
              <kbd className="rounded-[var(--radius-xs)] border border-[var(--border-default)] bg-[var(--surface-recessed)] px-1.5 py-0.5 text-[10.5px] font-mono-tabular text-[var(--text-muted)]">
                ESC
              </kbd>
            </div>
            <Command.List className="max-h-[380px] overflow-y-auto p-2">
              <Command.Empty className="py-8 text-center text-[12.5px] text-[var(--text-muted)]">
                No matching commands or entities.
              </Command.Empty>

              <Command.Group heading="Navigation">
                <Command.Item onSelect={() => go('/fleet')}>
                  <span className="flex items-center gap-2">
                    <Activity className="h-4 w-4" /> Fleet Tower
                  </span>
                  <span className="text-[11px] text-[var(--text-muted)]">/fleet</span>
                </Command.Item>
                <Command.Item onSelect={() => go('/reviews')}>
                  <span className="flex items-center gap-2">
                    <CheckSquare className="h-4 w-4" /> Review Queue (Human Gates)
                  </span>
                  <span className="text-[11px] text-[var(--text-muted)]">/reviews</span>
                </Command.Item>
                <Command.Item onSelect={() => go('/specs')}>
                  <span className="flex items-center gap-2">
                    <FileCode2 className="h-4 w-4" /> OpenSpecs &amp; Batch Dispatch
                  </span>
                  <span className="text-[11px] text-[var(--text-muted)]">/specs</span>
                </Command.Item>
                <Command.Item onSelect={() => go('/issues')}>
                  <span className="flex items-center gap-2">
                    <Layers className="h-4 w-4" /> Issue Intake Pipeline
                  </span>
                  <span className="text-[11px] text-[var(--text-muted)]">/issues</span>
                </Command.Item>
                <Command.Item onSelect={() => go('/templates')}>
                  <span className="flex items-center gap-2">
                    <Workflow className="h-4 w-4" /> SOP Templates (Read-Only)
                  </span>
                  <span className="text-[11px] text-[var(--text-muted)]">/templates</span>
                </Command.Item>
                <Command.Item onSelect={() => go('/capacity')}>
                  <span className="flex items-center gap-2">
                    <Gauge className="h-4 w-4" /> Capacity &amp; Resource Locks
                  </span>
                  <span className="text-[11px] text-[var(--text-muted)]">/capacity</span>
                </Command.Item>
              </Command.Group>

              {runs.length > 0 && (
                <Command.Group heading="Recent Runs">
                  {runs.slice(0, 8).map((run) => (
                    <Command.Item
                      key={run.id}
                      value={`run ${run.specChangeKey} ${run.id} ${run.state}`}
                      onSelect={() => go(`/runs/${run.id}/g/${run.generation}`)}
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <GitPullRequest className="h-3.5 w-3.5 shrink-0" />
                        <span className="truncate font-mono-tabular">{run.specChangeKey}</span>
                      </span>
                      <span className="text-[11px] font-mono-tabular text-[var(--text-muted)] shrink-0">
                        g{run.generation} · {run.state}
                      </span>
                    </Command.Item>
                  ))}
                </Command.Group>
              )}

              {projects.length > 0 && (
                <Command.Group heading="Switch Repository">
                  {projects.map((p) => (
                    <Command.Item
                      key={p.id}
                      value={`repo ${p.forgeRepoId} ${p.forgeInstance}`}
                      onSelect={() => {
                        setActiveProjectId(p.id);
                        setCommandOpen(false);
                      }}
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <FolderGit2 className="h-3.5 w-3.5 shrink-0" />
                        <span className="truncate">{p.forgeRepoId}</span>
                      </span>
                      <span className="text-[11px] text-[var(--text-muted)]">{p.forgeKind}</span>
                    </Command.Item>
                  ))}
                </Command.Group>
              )}

              <Command.Group heading="Preferences">
                <Command.Item
                  onSelect={() => {
                    setTheme('dark');
                    setCommandOpen(false);
                  }}
                >
                  <span className="flex items-center gap-2">
                    <Moon className="h-3.5 w-3.5" /> Theme: Obsidian Dark
                  </span>
                </Command.Item>
                <Command.Item
                  onSelect={() => {
                    setTheme('light');
                    setCommandOpen(false);
                  }}
                >
                  <span className="flex items-center gap-2">
                    <Sun className="h-3.5 w-3.5" /> Theme: Paper Light
                  </span>
                </Command.Item>
                <Command.Item
                  onSelect={() => {
                    setTheme('oled');
                    setCommandOpen(false);
                  }}
                >
                  <span className="flex items-center gap-2">
                    <Moon className="h-3.5 w-3.5" /> Theme: OLED True Black
                  </span>
                </Command.Item>
                <Command.Item
                  onSelect={() => {
                    setCommandOpen(false);
                    openSettings('repos');
                  }}
                >
                  <span className="flex items-center gap-2">
                    <Settings className="h-3.5 w-3.5" /> Open Workspace Settings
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
