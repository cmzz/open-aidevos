import React, { useState } from 'react';
import { NavLink, Navigate, useParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import {
  Bot,
  CheckCircle2,
  Database,
  Gauge,
  KeyRound,
  Languages,
  Monitor,
  Moon,
  Plug,
  ShieldCheck,
  SlidersHorizontal,
  Sun,
  Users,
  Workflow,
} from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Input, Select } from '../../components/ui/Input';
import { useToast } from '../../components/ui/Toast';
import { useAuth } from '../../lib/auth';
import { cn } from '../../lib/cn';
import { useI18n } from '../../lib/i18n';
import { useTheme, type ThemeMode } from '../../lib/theme';
import type { ForgeKind } from '../../lib/types';
import {
  resolveSettingsPath,
  SETTINGS_SECTIONS,
  useWorkspace,
  type SettingsSection,
} from '../../lib/workspace';
import { CapacityPage } from '../governance/CapacityPage';
import { TemplatesPage } from '../governance/TemplatesPage';

export { resolveSettingsPath, SETTINGS_SECTIONS } from '../../lib/workspace';

const sectionIcons: Record<SettingsSection, React.ComponentType<{ className?: string }>> = {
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

const themeOptions: Array<{
  id: ThemeMode;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'dark', label: 'Obsidian Dark', icon: Moon },
  { id: 'light', label: 'Paper Light', icon: Sun },
  { id: 'oled', label: 'OLED', icon: Monitor },
];

function isSettingsSection(value: string | undefined): value is SettingsSection {
  return SETTINGS_SECTIONS.includes(value as SettingsSection);
}

function SettingsPanel({
  action,
  children,
  description,
  title,
}: {
  action?: React.ReactNode;
  children: React.ReactNode;
  description: string;
  title: string;
}): React.ReactElement {
  return (
    <section className="surface-card p-5">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">{title}</h2>
          <p className="mt-1 max-w-[760px] text-[13px] text-[var(--text-secondary)]">{description}</p>
        </div>
        {action}
      </div>
      <div className="mt-5">{children}</div>
    </section>
  );
}

function DetailRow({
  label,
  value,
}: {
  label: string;
  value: React.ReactNode;
}): React.ReactElement {
  return (
    <div className="flex items-center justify-between gap-4 border-b border-[var(--border-subtle)] py-2.5 last:border-b-0">
      <span className="text-[13px] text-[var(--text-secondary)]">{label}</span>
      <span className="min-w-0 truncate font-mono-tabular text-[13px] text-[var(--text-primary)]">
        {value}
      </span>
    </div>
  );
}

export function SettingsLayout(): React.ReactElement {
  const { section } = useParams();
  const {
    api,
    defaultBackend,
    defaultModel,
    projects,
    setActiveProjectId,
    setDefaultBackend,
    setDefaultModel,
  } = useWorkspace();
  const {
    auth,
    bearerToken,
    clearSession,
    refreshAuth,
    setBearerToken,
  } = useAuth();
  const { formatEnum, locale, setLocale, t } = useI18n();
  const { setTheme, theme } = useTheme();
  const queryClient = useQueryClient();
  const { pushToast } = useToast();

  const [tokenDraft, setTokenDraft] = useState(bearerToken);
  const [savingAuth, setSavingAuth] = useState(false);
  const [savingRepo, setSavingRepo] = useState(false);
  const [newProject, setNewProject] = useState({
    forgeKind: 'github' as ForgeKind,
    forgeInstance: 'github.com',
    forgeRepoId: '',
    defaultBranch: 'main',
    localRepoPath: '',
  });

  if (!isSettingsSection(section)) {
    return <Navigate to={resolveSettingsPath('general')} replace />;
  }

  const activeSection = section;

  async function handleSessionSubmit(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    setSavingAuth(true);
    try {
      setBearerToken(tokenDraft);
      await refreshAuth();
      pushToast('ok', t('auth.authenticated'));
    } catch {
      pushToast('err', t('auth.invalidToken'));
    } finally {
      setSavingAuth(false);
    }
  }

  async function handleRegisterRepository(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    setSavingRepo(true);
    try {
      const created = await api.registerProject({
        forgeKind: newProject.forgeKind,
        forgeInstance: newProject.forgeInstance.trim(),
        forgeRepoId: newProject.forgeRepoId.trim(),
        defaultBranch: newProject.defaultBranch.trim() || 'main',
        localRepoPath: newProject.localRepoPath.trim() || undefined,
      });
      await queryClient.invalidateQueries({ queryKey: ['projects'] });
      if (created.id) setActiveProjectId(created.id);
      setNewProject({
        forgeKind: 'github',
        forgeInstance: 'github.com',
        forgeRepoId: '',
        defaultBranch: 'main',
        localRepoPath: '',
      });
      pushToast('ok', `${t('settings.addRepository')}: ${created.forgeRepoId}`);
    } catch (error) {
      pushToast('err', error instanceof Error ? error.message : t('settings.saveFailed'));
    } finally {
      setSavingRepo(false);
    }
  }

  return (
    <div className="min-h-full bg-[var(--surface-canvas)]">
      <header className="border-b border-[var(--border-subtle)] bg-[var(--surface-sidebar)] px-6 py-5">
        <div className="mx-auto max-w-[1440px]">
          <div className="flex items-center gap-2 text-[12px] text-[var(--text-muted)]">
            <span>{t('nav.console')}</span>
            <span>/</span>
            <span>{t('settings.title')}</span>
          </div>
          <h1 className="mt-1 text-[22px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
            {t('settings.title')}
          </h1>
          <p className="mt-1 text-[13.5px] text-[var(--text-secondary)]">{t('settings.subtitle')}</p>
        </div>
      </header>

      <div className="mx-auto grid max-w-[1440px] grid-cols-1 gap-6 px-6 py-6 lg:grid-cols-[230px_minmax(0,1fr)]">
        <nav className="h-fit lg:sticky lg:top-6">
          <div className="grid grid-cols-2 gap-1 lg:grid-cols-1">
            {SETTINGS_SECTIONS.map((item) => {
              const Icon = sectionIcons[item];
              return (
                <NavLink
                  key={item}
                  to={resolveSettingsPath(item)}
                  className={cn(
                    'flex items-center gap-2.5 rounded-[var(--radius-sm)] px-3 py-2.5 text-[13px] font-medium transition-colors',
                    activeSection === item
                      ? 'bg-[var(--surface-active)] text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]',
                  )}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span>{t(`settings.section.${item}`)}</span>
                </NavLink>
              );
            })}
          </div>
        </nav>

        <main className="min-w-0 space-y-4">
          {activeSection === 'general' && (
            <>
              <SettingsPanel
                title={t('settings.section.general')}
                description={t('settings.generalDescription')}
              >
                <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
                  <div>
                    <div className="text-[13px] font-medium text-[var(--text-primary)]">
                      {t('settings.localePreference')}
                    </div>
                    <div className="mt-2 grid grid-cols-2 gap-2">
                      <Button
                        variant={locale === 'zh-CN' ? 'primary' : 'secondary'}
                        onClick={() => setLocale('zh-CN')}
                      >
                        简体中文
                      </Button>
                      <Button
                        variant={locale === 'en-US' ? 'primary' : 'secondary'}
                        onClick={() => setLocale('en-US')}
                      >
                        English
                      </Button>
                    </div>
                    <p className="mt-2 text-[12px] text-[var(--text-muted)]">
                      {t('settings.localeStoredSafely')}
                    </p>
                  </div>

                  <div>
                    <div className="text-[13px] font-medium text-[var(--text-primary)]">
                      {t('common.theme')}
                    </div>
                    <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-3">
                      {themeOptions.map((option) => {
                        const Icon = option.icon;
                        return (
                          <Button
                            key={option.id}
                            size="sm"
                            variant={theme === option.id ? 'primary' : 'secondary'}
                            onClick={() => setTheme(option.id)}
                          >
                            <Icon className="h-4 w-4" />
                            {option.label}
                          </Button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </SettingsPanel>

              <SettingsPanel
                title={t('settings.defaultBackend')}
                description={t('settings.defaultsDescription')}
              >
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  <label className="block">
                    <span className="mb-1.5 block text-[13px] text-[var(--text-secondary)]">
                      {t('settings.defaultBackend')}
                    </span>
                    <Select
                      value={defaultBackend}
                      onChange={(event) => setDefaultBackend(event.target.value)}
                    >
                      <option value="">{t('settings.templateDefault')}</option>
                      <option value="codex">codex</option>
                      <option value="claude-code">claude-code</option>
                      <option value="opencode">opencode</option>
                      <option value="internal-cli">internal-cli</option>
                      <option value="demo">demo</option>
                    </Select>
                  </label>
                  <label className="block">
                    <span className="mb-1.5 block text-[13px] text-[var(--text-secondary)]">
                      {t('settings.defaultModel')}
                    </span>
                    <Input
                      value={defaultModel}
                      onChange={(event) => setDefaultModel(event.target.value)}
                      placeholder={t('settings.modelPlaceholder')}
                    />
                  </label>
                </div>
              </SettingsPanel>
            </>
          )}

          {activeSection === 'tokens' && (
            <SettingsPanel
              title={t('settings.personalTokens')}
              description={t('settings.tokenDescription')}
              action={<Badge variant="attested">{t('settings.tokenMemoryOnly')}</Badge>}
            >
              <form onSubmit={(event) => void handleSessionSubmit(event)} className="space-y-3">
                <label className="block">
                  <span className="mb-1.5 block text-[13px] text-[var(--text-secondary)]">
                    {t('auth.bearerToken')}
                  </span>
                  <Input
                    type="password"
                    autoComplete="off"
                    data-1p-ignore="true"
                    data-lpignore="true"
                    value={tokenDraft}
                    onChange={(event) => setTokenDraft(event.target.value)}
                    placeholder={t('auth.tokenPlaceholder')}
                  />
                </label>
                <div className="flex flex-wrap gap-2">
                  <Button type="submit" variant="primary" loading={savingAuth}>
                    {t('auth.authenticate')}
                  </Button>
                  <Button
                    variant="secondary"
                    disabled={!bearerToken}
                    onClick={() => {
                      setTokenDraft('');
                      clearSession();
                      pushToast('info', t('settings.sessionCleared'));
                    }}
                  >
                    {t('settings.clearSession')}
                  </Button>
                </div>
              </form>
            </SettingsPanel>
          )}

          {activeSection === 'repos' && (
            <>
              <SettingsPanel
                title={t('settings.repositories')}
                description={t('settings.repositoryDescription')}
                action={<Badge variant="info">{t('common.itemCount', { count: projects.length })}</Badge>}
              >
                <div className="space-y-2">
                  {projects.map((project) => (
                    <div
                      key={project.id}
                      className="flex items-center justify-between gap-4 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-recessed)] px-3.5 py-3"
                    >
                      <div className="min-w-0">
                        <div className="truncate text-[13px] font-medium text-[var(--text-primary)]">
                          {project.forgeRepoId}
                        </div>
                        <div className="truncate font-mono-tabular text-[12px] text-[var(--text-muted)]">
                          {formatEnum('forgeKind', project.forgeKind)} · {project.forgeInstance} ·{' '}
                          {project.defaultBranch}
                        </div>
                      </div>
                      <Button size="sm" variant="ghost" onClick={() => setActiveProjectId(project.id)}>
                        {t('common.select')}
                      </Button>
                    </div>
                  ))}
                  {projects.length === 0 && (
                    <div className="rounded-[var(--radius-sm)] border border-dashed border-[var(--border-default)] px-4 py-6 text-center text-[13px] text-[var(--text-muted)]">
                      {t('nav.noRepositories')}
                    </div>
                  )}
                </div>
              </SettingsPanel>

              <SettingsPanel
                title={t('settings.addRepository')}
                description={t('settings.repositoryDescription')}
              >
                <form onSubmit={(event) => void handleRegisterRepository(event)} className="space-y-4">
                  <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                    <label className="block">
                      <span className="mb-1.5 block text-[13px] text-[var(--text-secondary)]">
                        {t('settings.forgeKind')}
                      </span>
                      <Select
                        value={newProject.forgeKind}
                        onChange={(event) =>
                          setNewProject({
                            ...newProject,
                            forgeKind: event.target.value as ForgeKind,
                          })
                        }
                      >
                        <option value="github">GitHub</option>
                        <option value="ghe">GitHub Enterprise</option>
                        <option value="gitlab">GitLab</option>
                        <option value="gitea">Gitea</option>
                      </Select>
                    </label>
                    <label className="block">
                      <span className="mb-1.5 block text-[13px] text-[var(--text-secondary)]">
                        {t('settings.forgeInstance')}
                      </span>
                      <Input
                        value={newProject.forgeInstance}
                        onChange={(event) =>
                          setNewProject({ ...newProject, forgeInstance: event.target.value })
                        }
                        placeholder="github.com"
                        required
                      />
                    </label>
                    <label className="block">
                      <span className="mb-1.5 block text-[13px] text-[var(--text-secondary)]">
                        {t('settings.repositoryId')}
                      </span>
                      <Input
                        value={newProject.forgeRepoId}
                        onChange={(event) =>
                          setNewProject({ ...newProject, forgeRepoId: event.target.value })
                        }
                        placeholder="org/repository"
                        required
                      />
                    </label>
                    <label className="block">
                      <span className="mb-1.5 block text-[13px] text-[var(--text-secondary)]">
                        {t('settings.defaultBranch')}
                      </span>
                      <Input
                        value={newProject.defaultBranch}
                        onChange={(event) =>
                          setNewProject({ ...newProject, defaultBranch: event.target.value })
                        }
                        placeholder="main"
                      />
                    </label>
                  </div>
                  <label className="block">
                    <span className="mb-1.5 block text-[13px] text-[var(--text-secondary)]">
                      {t('settings.localRepositoryPath')}
                    </span>
                    <Input
                      value={newProject.localRepoPath}
                      onChange={(event) =>
                        setNewProject({ ...newProject, localRepoPath: event.target.value })
                      }
                      placeholder="/workspace/repo"
                    />
                  </label>
                  <Button type="submit" variant="primary" loading={savingRepo}>
                    {t('settings.addRepository')}
                  </Button>
                </form>
              </SettingsPanel>
            </>
          )}

          {activeSection === 'integrations' && (
            <SettingsPanel
              title={t('settings.issueSources')}
              description={t('settings.issueSourceDescription')}
              action={<Badge variant="neutral">{t('common.pending')}</Badge>}
            >
              <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                {[
                  { label: t('settings.integrationKind'), value: t('common.default') },
                  { label: t('settings.integrationName'), value: t('common.none') },
                  { label: t('settings.lastSync'), value: t('common.notAvailable') },
                ].map((item) => (
                  <div
                    key={item.label}
                    className="rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-recessed)] p-3.5"
                  >
                    <div className="text-[12px] text-[var(--text-muted)]">{item.label}</div>
                    <div className="mt-1 text-[13px] text-[var(--text-primary)]">{item.value}</div>
                  </div>
                ))}
              </div>
            </SettingsPanel>
          )}

          {activeSection === 'models' && (
            <SettingsPanel
              title={t('settings.modelRouting')}
              description={t('settings.modelRoutingDescription')}
              action={<Badge variant="attested">{t('settings.credentialBoundary')}</Badge>}
            >
              <div className="space-y-1">
                <DetailRow label={t('settings.coderBackend')} value={defaultBackend || t('settings.templateDefault')} />
                <DetailRow label={t('settings.modelRoute')} value={defaultModel || t('common.default')} />
                <DetailRow label={t('settings.reviewerRoute')} value={t('common.default')} />
                <DetailRow label={t('settings.llmGateway')} value={t('common.notAvailable')} />
                <DetailRow label={t('settings.airGappedMode')} value={t('common.disabled')} />
              </div>
            </SettingsPanel>
          )}

          {activeSection === 'templates' && <TemplatesPage embedded />}

          {activeSection === 'capacity' && <CapacityPage embedded />}

          {activeSection === 'members' && (
            <SettingsPanel
              title={t('settings.members')}
              description={t('settings.membersDescription')}
              action={<Badge variant="info">{t('settings.memberCount', { count: auth?.roles.length ?? 0 })}</Badge>}
            >
              <div className="rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-recessed)] p-4">
                <DetailRow label={t('auth.subject')} value={auth?.subject ?? t('common.unknown')} />
                <DetailRow label={t('auth.organization')} value={auth?.orgId ?? t('common.none')} />
                <DetailRow
                  label={t('auth.roles')}
                  value={
                    auth?.roles.length
                      ? auth.roles.map((role) => formatEnum('memberRole', role)).join(', ')
                      : t('common.none')
                  }
                />
              </div>
            </SettingsPanel>
          )}

          {activeSection === 'auth' && (
            <>
              <SettingsPanel
                title={t('settings.auth')}
                description={t('settings.authDescription')}
                action={
                  <Badge variant={auth?.authMode === 'oidc' ? 'attested' : 'neutral'}>
                    {formatEnum('authMode', auth?.authMode)}
                  </Badge>
                }
              >
                <div className="space-y-1">
                  <DetailRow label={t('settings.authMode')} value={formatEnum('authMode', auth?.authMode)} />
                  <DetailRow label={t('auth.subject')} value={auth?.subject ?? t('common.unknown')} />
                  <DetailRow label={t('auth.organization')} value={auth?.orgId ?? t('common.none')} />
                  <DetailRow
                    label={t('auth.roles')}
                    value={
                      auth?.roles.length
                        ? auth.roles.map((role) => formatEnum('memberRole', role)).join(', ')
                        : t('common.none')
                    }
                  />
                </div>
              </SettingsPanel>

              <SettingsPanel
                title={t('settings.sessionSecurity')}
                description={t('settings.failClosedAuth')}
                action={<Badge variant="success">{t('settings.noTenantFallback')}</Badge>}
              >
                <div className="flex flex-wrap gap-2">
                  <Button variant="secondary" onClick={() => void refreshAuth()}>
                    {t('auth.refreshSession')}
                  </Button>
                  <Button
                    variant="danger"
                    disabled={!bearerToken}
                    onClick={() => {
                      setTokenDraft('');
                      clearSession();
                      pushToast('info', t('settings.sessionCleared'));
                    }}
                  >
                    {t('auth.signOut')}
                  </Button>
                </div>
              </SettingsPanel>
            </>
          )}
        </main>
      </div>
    </div>
  );
}
