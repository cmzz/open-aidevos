import React, { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Check, FolderGit2, KeyRound, Monitor, Moon, Plus, Sliders, Sun } from 'lucide-react';
import { useAuth } from '../../lib/auth';
import { cn } from '../../lib/cn';
import { useTheme, type ThemeMode } from '../../lib/theme';
import type { ForgeKind } from '../../lib/types';
import { useWorkspace } from '../../lib/workspace';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { Input, Select } from '../ui/Input';
import { Modal } from '../ui/Modal';
import { useToast } from '../ui/Toast';

export function SettingsModal(): React.ReactElement {
  const { auth, bearerToken, setBearerToken, clearSession, refreshAuth } = useAuth();
  const { theme, setTheme } = useTheme();
  const {
    api,
    projects,
    settingsOpen,
    setSettingsOpen,
    settingsTab,
    openSettings,
    setActiveProjectId,
    defaultBackend,
    setDefaultBackend,
    defaultModel,
    setDefaultModel,
  } = useWorkspace();
  const { pushToast } = useToast();
  const queryClient = useQueryClient();

  const [tokenDraft, setTokenDraft] = useState(bearerToken);
  const [savingAuth, setSavingAuth] = useState(false);

  const [newProj, setNewProj] = useState({
    forgeKind: 'github' as ForgeKind,
    forgeInstance: 'github.com',
    forgeRepoId: '',
    defaultBranch: 'main',
    localRepoPath: '',
  });
  const [savingRepo, setSavingRepo] = useState(false);

  const tabs: Array<{ id: 'appearance' | 'auth' | 'repos' | 'defaults'; label: string; icon: React.ReactNode }> = [
    { id: 'appearance', label: 'Appearance', icon: <Moon className="h-3.5 w-3.5" /> },
    { id: 'repos', label: 'Repositories', icon: <FolderGit2 className="h-3.5 w-3.5" /> },
    { id: 'auth', label: 'Auth & Session', icon: <KeyRound className="h-3.5 w-3.5" /> },
    { id: 'defaults', label: 'Defaults', icon: <Sliders className="h-3.5 w-3.5" /> },
  ];

  async function handleSaveToken(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    setSavingAuth(true);
    try {
      setBearerToken(tokenDraft);
      await refreshAuth();
      pushToast('ok', 'Session credentials updated (stored in memory only).');
    } finally {
      setSavingAuth(false);
    }
  }

  async function handleRegisterRepo(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    setSavingRepo(true);
    try {
      const created = await api.registerProject({
        forgeKind: newProj.forgeKind,
        forgeInstance: newProj.forgeInstance.trim(),
        forgeRepoId: newProj.forgeRepoId.trim(),
        defaultBranch: newProj.defaultBranch.trim() || 'main',
        localRepoPath: newProj.localRepoPath.trim() || undefined,
      });
      await queryClient.invalidateQueries({ queryKey: ['projects'] });
      if (created?.id) setActiveProjectId(created.id);
      setNewProj({
        forgeKind: 'github',
        forgeInstance: 'github.com',
        forgeRepoId: '',
        defaultBranch: 'main',
        localRepoPath: '',
      });
      pushToast('ok', `Registered repository ${created.forgeRepoId || newProj.forgeRepoId}.`);
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : 'Failed to register repository.');
    } finally {
      setSavingRepo(false);
    }
  }

  const themeOptions: Array<{ id: ThemeMode; label: string; desc: string; icon: React.ReactNode }> = [
    { id: 'dark', label: 'Obsidian Dark', desc: 'Layered charcoal surfaces (Default)', icon: <Moon className="h-4 w-4" /> },
    { id: 'light', label: 'Paper Light', desc: 'High-readability engineering daylight', icon: <Sun className="h-4 w-4" /> },
    { id: 'oled', label: 'OLED True Black', desc: 'Pure #000000 canvas with crisp borders', icon: <Monitor className="h-4 w-4" /> },
  ];

  return (
    <Modal
      open={settingsOpen}
      onOpenChange={setSettingsOpen}
      title="Workspace Settings"
      description="Configure appearance, connected Git repositories, OIDC session, and dispatch defaults."
      size="lg"
    >
      <div className="flex flex-col sm:flex-row gap-5">
        <nav className="flex sm:flex-col gap-1 sm:w-[165px] shrink-0 border-b sm:border-b-0 sm:border-r border-[var(--border-subtle)] pb-3 sm:pb-0 sm:pr-4">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => openSettings(tab.id)}
              className={cn(
                'flex items-center gap-2 rounded-[var(--radius-sm)] px-2.5 py-2 text-[13px] font-medium cursor-pointer transition-colors text-left',
                settingsTab === tab.id
                  ? 'bg-[var(--surface-active)] text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]',
              )}
            >
              {tab.icon}
              <span>{tab.label}</span>
            </button>
          ))}
        </nav>

        <div className="flex-1 min-w-0">
          {settingsTab === 'appearance' && (
            <div className="space-y-3">
              <div className="text-[13px] font-semibold text-[var(--text-primary)]">Theme</div>
              <div className="grid grid-cols-1 gap-2.5">
                {themeOptions.map((opt) => {
                  const selected = theme === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setTheme(opt.id)}
                      className={cn(
                        'flex items-center justify-between rounded-[var(--radius-md)] border px-3.5 py-3 text-left cursor-pointer transition-colors',
                        selected
                          ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-muted)]'
                          : 'border-[var(--border-default)] bg-[var(--surface-recessed)] hover:bg-[var(--surface-hover)]',
                      )}
                    >
                      <div className="flex items-center gap-3">
                        <span className="text-[var(--text-primary)]">{opt.icon}</span>
                        <div>
                          <div className="text-[13px] font-medium text-[var(--text-primary)]">{opt.label}</div>
                          <div className="text-[12px] text-[var(--text-secondary)]">{opt.desc}</div>
                        </div>
                      </div>
                      {selected && <Check className="h-4 w-4 text-[var(--accent-primary-text)]" />}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {settingsTab === 'repos' && (
            <div className="space-y-5">
              <div>
                <div className="text-[13px] font-semibold text-[var(--text-primary)] mb-2">
                  Connected Repositories ({projects.length})
                </div>
                {projects.length === 0 ? (
                  <p className="text-[12.5px] text-[var(--text-secondary)]">No Git repositories registered yet.</p>
                ) : (
                  <div className="space-y-1.5">
                    {projects.map((p) => (
                      <div
                        key={p.id}
                        className="flex items-center justify-between rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--surface-recessed)] px-3 py-2 text-[12.5px]"
                      >
                        <div className="min-w-0">
                          <span className="font-mono-tabular text-[var(--text-primary)]">
                            {p.forgeKind}://{p.forgeInstance}/{p.forgeRepoId}
                          </span>
                          <span className="ml-2 text-[var(--text-muted)]">({p.defaultBranch})</span>
                        </div>
                        <Badge variant="neutral">{p.forgeKind.toUpperCase()}</Badge>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <form
                onSubmit={(e) => void handleRegisterRepo(e)}
                className="space-y-3 border-t border-[var(--border-subtle)] pt-4"
              >
                <div className="text-[13px] font-semibold text-[var(--text-primary)] flex items-center gap-1.5">
                  <Plus className="h-3.5 w-3.5" />
                  Register Git Repository
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[11.5px] text-[var(--text-secondary)] mb-1">Git Forge</label>
                    <Select
                      value={newProj.forgeKind}
                      onChange={(e) => setNewProj({ ...newProj, forgeKind: e.target.value as ForgeKind })}
                    >
                      <option value="github">GitHub</option>
                      <option value="ghe">GitHub Enterprise</option>
                      <option value="gitlab">GitLab</option>
                      <option value="gitea">Gitea</option>
                    </Select>
                  </div>
                  <div>
                    <label className="block text-[11.5px] text-[var(--text-secondary)] mb-1">Forge Instance</label>
                    <Input
                      value={newProj.forgeInstance}
                      onChange={(e) => setNewProj({ ...newProj, forgeInstance: e.target.value })}
                      placeholder="github.com"
                      required
                    />
                  </div>
                  <div>
                    <label className="block text-[11.5px] text-[var(--text-secondary)] mb-1">Repository (owner/repo)</label>
                    <Input
                      value={newProj.forgeRepoId}
                      onChange={(e) => setNewProj({ ...newProj, forgeRepoId: e.target.value })}
                      placeholder="org/service-api"
                      required
                    />
                  </div>
                  <div>
                    <label className="block text-[11.5px] text-[var(--text-secondary)] mb-1">Default Branch</label>
                    <Input
                      value={newProj.defaultBranch}
                      onChange={(e) => setNewProj({ ...newProj, defaultBranch: e.target.value })}
                      placeholder="main"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-[11.5px] text-[var(--text-secondary)] mb-1">
                    Local Mirror Path (optional — leave blank to auto-clone)
                  </label>
                  <Input
                    value={newProj.localRepoPath}
                    onChange={(e) => setNewProj({ ...newProj, localRepoPath: e.target.value })}
                    placeholder="/workspace/repo"
                  />
                </div>
                <Button type="submit" variant="primary" loading={savingRepo}>
                  Save Repository
                </Button>
              </form>
            </div>
          )}

          {settingsTab === 'auth' && (
            <div className="space-y-4">
              <div className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--surface-recessed)] p-3.5 space-y-2 text-[12.5px]">
                <div className="flex items-center justify-between">
                  <span className="text-[var(--text-secondary)]">Auth Mode</span>
                  <Badge variant={auth?.authMode === 'oidc' ? 'attested' : 'neutral'}>
                    {(auth?.authMode ?? 'dev').toUpperCase()}
                  </Badge>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[var(--text-secondary)]">Subject</span>
                  <span className="font-mono-tabular text-[var(--text-primary)]">{auth?.subject ?? '—'}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[var(--text-secondary)]">Roles</span>
                  <span className="font-mono-tabular text-[var(--text-primary)]">
                    {auth?.roles?.length ? auth.roles.join(', ') : 'none'}
                  </span>
                </div>
              </div>

              <form onSubmit={(e) => void handleSaveToken(e)} className="space-y-2.5">
                <label className="block text-[12px] text-[var(--text-secondary)]">
                  OIDC Bearer Token (Memory-Only — cleared on refresh)
                </label>
                <Input
                  type="password"
                  autoComplete="off"
                  data-1p-ignore="true"
                  data-lpignore="true"
                  value={tokenDraft}
                  onChange={(e) => setTokenDraft(e.target.value)}
                  placeholder="Optional Bearer JWT for OIDC mode"
                />
                <div className="flex items-center gap-2">
                  <Button type="submit" variant="primary" loading={savingAuth}>
                    Apply Token
                  </Button>
                  {bearerToken && (
                    <Button
                      variant="danger"
                      onClick={() => {
                        setTokenDraft('');
                        clearSession();
                        pushToast('info', 'Cleared in-memory session token.');
                      }}
                    >
                      Clear Session
                    </Button>
                  )}
                </div>
              </form>
            </div>
          )}

          {settingsTab === 'defaults' && (
            <div className="space-y-4">
              <p className="text-[12.5px] text-[var(--text-secondary)]">
                Optional defaults pre-filled in the Batch Wave Dispatch bar. Leave blank to inherit the SOP
                workflow template defaults.
              </p>
              <div className="space-y-3">
                <div>
                  <label className="block text-[12px] text-[var(--text-secondary)] mb-1">
                    Default Agent Backend Override
                  </label>
                  <Select value={defaultBackend} onChange={(e) => setDefaultBackend(e.target.value)}>
                    <option value="">Template Default</option>
                    <option value="codex">codex</option>
                    <option value="claude-code">claude-code</option>
                    <option value="opencode">opencode</option>
                    <option value="internal-cli">internal-cli</option>
                    <option value="demo">demo</option>
                  </Select>
                </div>
                <div>
                  <label className="block text-[12px] text-[var(--text-secondary)] mb-1">
                    Default Model Override
                  </label>
                  <Input
                    value={defaultModel}
                    onChange={(e) => setDefaultModel(e.target.value)}
                    placeholder="e.g. claude-sonnet-4, gpt-5"
                  />
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}
