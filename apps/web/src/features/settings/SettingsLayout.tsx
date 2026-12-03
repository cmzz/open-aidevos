import React, { useEffect, useState } from 'react';
import { Navigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Copy,
  KeyRound,
  Monitor,
  Moon,
  Plus,
  RefreshCw,
  Sun,
  Trash2,
  UserPlus,
} from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Input, Select } from '../../components/ui/Input';
import { useToast } from '../../components/ui/Toast';
import { ApiError } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { cn } from '../../lib/cn';
import { useI18n } from '../../lib/i18n';
import { useTheme, type ThemeMode } from '../../lib/theme';
import type {
  AccountRole,
  BackendCapability,
  CoderBackendName,
  ForgeKind,
  GatewayRouteOption,
  OrgSettingsDocument,
  ProjectConnectionTestResult,
  RuntimeCapabilities,
  RoutingPreset,
  TrackerConnection,
  TrackerKind,
  UpdateProjectInput,
} from '../../lib/types';
import {
  resolveSettingsPath,
  SETTINGS_SECTIONS,
  useWorkspace,
  type SettingsSection,
} from '../../lib/workspace';
import { CapacityPage } from '../governance/CapacityPage';
import { TemplatesPage } from '../governance/TemplatesPage';

export { resolveSettingsPath, SETTINGS_SECTIONS } from '../../lib/workspace';

const themeOptions: Array<{
  id: ThemeMode;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'dark', label: 'Obsidian Dark', icon: Moon },
  { id: 'light', label: 'Paper Light', icon: Sun },
  { id: 'oled', label: 'OLED', icon: Monitor },
];

const accountRoles: AccountRole[] = ['viewer', 'reviewer', 'maintainer', 'owner'];

const STATIC_BACKEND_CAPABILITIES: BackendCapability[] = [
  {
    id: 'codex',
    label: 'Codex',
    supportsWireApi: true,
    recommendedModels: ['auto/gpt-6.1-sol', 'auto/gpt-5.6-sol', 'gpt-5-codex'],
  },
  {
    id: 'claude-code',
    label: 'Claude Code',
    supportsWireApi: false,
    recommendedModels: ['claude-sonnet-4-5', 'claude-opus-4-5', 'claude-haiku-4-5'],
  },
  {
    id: 'opencode',
    label: 'OpenCode',
    supportsWireApi: false,
    recommendedModels: ['1zheai/mimo-v2.6-pro', '1zheai/mimo-v2.6-flash', 'zhipu/glm-4.5'],
  },
  {
    id: 'internal-cli',
    label: 'Internal CLI',
    supportsWireApi: false,
    recommendedModels: ['auto/gpt-5.6-sol', 'claude-sonnet-4-5', '1zheai/mimo-v2.6-pro'],
  },
  {
    id: 'acp',
    label: 'ACP',
    supportsWireApi: false,
    recommendedModels: ['auto/gpt-6.1-sol', 'claude-sonnet-4-5'],
  },
  {
    id: 'demo',
    label: 'Demo',
    supportsWireApi: false,
    recommendedModels: ['demo-deterministic-v1'],
  },
];

const STATIC_RUNTIME_CAPABILITIES: RuntimeCapabilities = {
  backends: STATIC_BACKEND_CAPABILITIES,
  wireApis: ['responses', 'chat'],
  defaults: {
    backend: 'codex',
    model: 'auto/gpt-6.1-sol',
  },
  gateway: {
    configured: false,
    reachable: false,
    mode: 'unknown',
    providers: { openai: false, anthropic: false },
    routes: [],
  },
};

export type GatewayRouteSelection = 'default' | 'route' | 'custom';

const DEFAULT_GATEWAY_ROUTE_VALUE = '__default_gateway_route__';
const CUSTOM_GATEWAY_ROUTE_VALUE = '__custom_gateway_route__';

export function resolveRecommendedModels(
  capabilities: RuntimeCapabilities | undefined,
  backend: CoderBackendName,
): string[] {
  const resolvedCapabilities = capabilities ?? STATIC_RUNTIME_CAPABILITIES;
  const backendCapability = resolvedCapabilities.backends.find((candidate) => candidate.id === backend);
  const defaultModel =
    resolvedCapabilities.defaults.backend === backend
      ? resolvedCapabilities.defaults.model
      : undefined;
  return [
    ...new Set(
      [defaultModel, ...(backendCapability?.recommendedModels ?? [])].filter(
        (model): model is string => Boolean(model),
      ),
    ),
  ];
}

export function deriveGatewayRouteSelection(
  routes: GatewayRouteOption[],
  gatewayRoute: string,
): GatewayRouteSelection {
  const normalizedRoute = gatewayRoute.trim();
  if (!normalizedRoute) return 'default';
  return routes.some((route) => route.id === normalizedRoute) ? 'route' : 'custom';
}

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

function ModelField({
  hint,
  id,
  label,
  onChange,
  placeholder,
  quickPicksLabel,
  required,
  showQuickPicks = false,
  suggestions,
  value,
}: {
  hint?: string;
  id: string;
  label: string;
  onChange: (value: string) => void;
  placeholder?: string;
  quickPicksLabel?: string;
  required?: boolean;
  showQuickPicks?: boolean;
  suggestions: string[];
  value: string;
}): React.ReactElement {
  return (
    <div className="block">
      <label
        className="mb-1.5 block text-[12px] text-[var(--text-secondary)]"
        htmlFor={id}
      >
        {label}
      </label>
      <Input
        id={id}
        list={`${id}-options`}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        required={required}
        value={value}
      />
      <datalist id={`${id}-options`}>
        {suggestions.map((model) => (
          <option key={model} value={model} />
        ))}
      </datalist>
      {showQuickPicks && suggestions.length > 0 && (
        <div className="mt-2">
          {quickPicksLabel && (
            <div className="text-[11px] text-[var(--text-muted)]">{quickPicksLabel}</div>
          )}
          <div className="mt-1 flex flex-wrap gap-1">
            {suggestions.map((model) => (
              <Button
                className="max-w-full font-mono-tabular"
                key={model}
                onClick={() => onChange(model)}
                size="xs"
                type="button"
                variant="secondary"
              >
                {model}
              </Button>
            ))}
          </div>
        </div>
      )}
      {hint && (
        <span className="mt-1 block text-[11px] text-[var(--text-muted)]">{hint}</span>
      )}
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
    authStatus,
    logout,
    membershipRole,
    refreshAuth,
    user,
  } = useAuth();
  const { formatEnum, isZh, locale, setLocale, t } = useI18n();
  const { setTheme, theme } = useTheme();
  const queryClient = useQueryClient();
  const { pushToast } = useToast();

  const requestedSection = isSettingsSection(section) ? section : null;
  const tokensQuery = useQuery({
    queryKey: ['api-tokens'],
    queryFn: () => api.listApiTokens(),
    enabled: requestedSection === 'tokens',
  });
  const membersQuery = useQuery({
    queryKey: ['org-members'],
    queryFn: () => api.listOrgMembers(),
    enabled: requestedSection === 'members',
  });
  const orgSettingsQuery = useQuery({
    queryKey: ['org-settings'],
    queryFn: () => api.getOrgSettings(),
    enabled: requestedSection === 'general' || requestedSection === 'models',
  });
  const runtimeCapabilitiesQuery = useQuery({
    queryKey: ['runtime-capabilities'],
    queryFn: () => api.getRuntimeCapabilities(),
    enabled: requestedSection === 'general' || requestedSection === 'models',
  });
  const trackersQuery = useQuery({
    queryKey: ['tracker-connections'],
    queryFn: () => api.listTrackers(),
    enabled: requestedSection === 'integrations',
  });

  const [newToken, setNewToken] = useState({
    name: '',
    role: 'viewer' as AccountRole,
    expiresAt: '',
  });
  const [createdToken, setCreatedToken] = useState<string | null>(null);
  const [creatingToken, setCreatingToken] = useState(false);
  const [tokenActionId, setTokenActionId] = useState('');
  const [newMember, setNewMember] = useState({
    email: '',
    displayName: '',
    password: '',
    role: 'viewer' as AccountRole,
  });
  const [addingMember, setAddingMember] = useState(false);
  const [memberActionId, setMemberActionId] = useState('');
  const [signingOut, setSigningOut] = useState(false);
  const [savingRepo, setSavingRepo] = useState(false);
  const [orgSettings, setOrgSettings] = useState<OrgSettingsDocument>({});
  const [savingOrgSettings, setSavingOrgSettings] = useState(false);
  const [editingProjectId, setEditingProjectId] = useState<string | null>(null);
  const [projectDraft, setProjectDraft] = useState<UpdateProjectInput>({});
  const [projectActionId, setProjectActionId] = useState('');
  const [projectTestResults, setProjectTestResults] = useState<
    Record<string, ProjectConnectionTestResult>
  >({});
  const [trackerDraft, setTrackerDraft] = useState({
    trackerKind: 'jira' as TrackerKind,
    name: '',
    baseUrl: '',
    secretRef: '',
    enabled: true,
  });
  const [editingTrackerId, setEditingTrackerId] = useState<string | null>(null);
  const [trackerActionId, setTrackerActionId] = useState('');
  const [savingTracker, setSavingTracker] = useState(false);
  const [trackerTestResults, setTrackerTestResults] = useState<
    Record<string, { ok: boolean; latencyMs: number; message: string }>
  >({});
  const [routingDraft, setRoutingDraft] = useState({
    name: '',
    backend: 'codex',
    model: '',
    reviewerBackend: '',
    reviewerModel: '',
    wireApi: '',
    gatewayRoute: '',
  });
  const [gatewayRouteMode, setGatewayRouteMode] = useState<GatewayRouteSelection>('default');
  const [savingRouting, setSavingRouting] = useState(false);
  const [newProject, setNewProject] = useState({
    forgeKind: 'github' as ForgeKind,
    forgeInstance: 'github.com',
    forgeRepoId: '',
    defaultBranch: 'main',
    forgeSecretRef: '',
    localRepoPath: '',
  });

  useEffect(() => {
    setCreatedToken(null);
    return () => setCreatedToken(null);
  }, [requestedSection]);

  useEffect(() => {
    if (orgSettingsQuery.data) {
      setOrgSettings(orgSettingsQuery.data);
      setDefaultBackend(orgSettingsQuery.data.defaultBackend ?? '');
      setDefaultModel(orgSettingsQuery.data.defaultModel ?? '');
    }
  }, [orgSettingsQuery.data, setDefaultBackend, setDefaultModel]);

  if (!requestedSection) {
    return <Navigate to={resolveSettingsPath('general')} replace />;
  }

  const activeSection = requestedSection;
  const accountAuthMode = authStatus?.authMode ?? auth?.authMode;
  const runtimeCapabilities = runtimeCapabilitiesQuery.data ?? STATIC_RUNTIME_CAPABILITIES;
  const backendCapabilities = runtimeCapabilities.backends;
  const gatewayRoutes = runtimeCapabilities.gateway.routes;
  const selectedRoutingBackend =
    backendCapabilities.find((backend) => backend.id === routingDraft.backend) ??
    backendCapabilities[0];
  const reviewerSuggestionBackend = (
    routingDraft.reviewerBackend || routingDraft.backend
  ) as CoderBackendName;
  const defaultSuggestionBackend = (
    defaultBackend || runtimeCapabilities.defaults.backend
  ) as CoderBackendName;
  const routingModelSuggestions = resolveRecommendedModels(
    runtimeCapabilities,
    routingDraft.backend as CoderBackendName,
  );
  const reviewerModelSuggestions = resolveRecommendedModels(
    runtimeCapabilities,
    reviewerSuggestionBackend,
  );
  const defaultModelSuggestions = resolveRecommendedModels(
    runtimeCapabilities,
    defaultSuggestionBackend,
  );

  async function handleCreateToken(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    setCreatingToken(true);
    try {
      const created = await api.createApiToken({
        name: newToken.name.trim(),
        role: newToken.role,
        expiresAt: newToken.expiresAt ? new Date(newToken.expiresAt).toISOString() : null,
      });
      setCreatedToken(created.token);
      setNewToken({ name: '', role: 'viewer', expiresAt: '' });
      await queryClient.invalidateQueries({ queryKey: ['api-tokens'] });
      pushToast('ok', t('settings.tokenCreated'));
    } catch (error) {
      pushToast('err', error instanceof ApiError ? error.message : t('settings.tokenOperationFailed'));
    } finally {
      setCreatingToken(false);
    }
  }

  async function copyCreatedToken(): Promise<void> {
    if (!createdToken) return;
    try {
      await navigator.clipboard.writeText(createdToken);
      pushToast('ok', t('settings.tokenCopied'));
    } catch {
      pushToast('err', t('settings.tokenCopyFailed'));
    }
  }

  async function revokeToken(id: string): Promise<void> {
    setTokenActionId(id);
    try {
      await api.revokeApiToken(id);
      await queryClient.invalidateQueries({ queryKey: ['api-tokens'] });
      pushToast('ok', t('settings.tokenRevokeSuccess'));
    } catch (error) {
      pushToast('err', error instanceof ApiError ? error.message : t('settings.tokenOperationFailed'));
    } finally {
      setTokenActionId('');
    }
  }

  async function addMember(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    setAddingMember(true);
    try {
      await api.addOrgMember({
        email: newMember.email.trim(),
        displayName: newMember.displayName.trim(),
        password: newMember.password,
        role: newMember.role,
      });
      setNewMember({ email: '', displayName: '', password: '', role: 'viewer' });
      await queryClient.invalidateQueries({ queryKey: ['org-members'] });
      pushToast('ok', t('settings.memberAdded'));
    } catch (error) {
      pushToast('err', error instanceof ApiError ? error.message : t('settings.memberOperationFailed'));
    } finally {
      setAddingMember(false);
    }
  }

  async function changeMemberRole(userId: string, role: AccountRole): Promise<void> {
    setMemberActionId(userId);
    try {
      await api.updateOrgMemberRole(userId, role);
      await queryClient.invalidateQueries({ queryKey: ['org-members'] });
      pushToast('ok', t('settings.memberRoleUpdated'));
    } catch (error) {
      await queryClient.invalidateQueries({ queryKey: ['org-members'] });
      pushToast(
        'err',
        error instanceof ApiError && error.code === 'last_owner'
          ? t('settings.lastOwner')
          : error instanceof ApiError
            ? error.message
            : t('settings.memberOperationFailed'),
      );
    } finally {
      setMemberActionId('');
    }
  }

  async function removeMember(userId: string): Promise<void> {
    setMemberActionId(userId);
    try {
      await api.removeOrgMember(userId);
      await queryClient.invalidateQueries({ queryKey: ['org-members'] });
      pushToast('ok', t('settings.memberRemoved'));
    } catch (error) {
      pushToast(
        'err',
        error instanceof ApiError && error.code === 'last_owner'
          ? t('settings.lastOwner')
          : error instanceof ApiError
            ? error.message
            : t('settings.memberOperationFailed'),
      );
    } finally {
      setMemberActionId('');
    }
  }

  async function signOut(): Promise<void> {
    setSigningOut(true);
    try {
      await logout();
      pushToast('ok', t('auth.signOut'));
    } catch (error) {
      pushToast('err', error instanceof Error ? error.message : t('errors.generic'));
    } finally {
      setSigningOut(false);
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
        forgeSecretRef: newProject.forgeSecretRef.trim() || undefined,
        localRepoPath: newProject.localRepoPath.trim() || undefined,
      });
      await queryClient.invalidateQueries({ queryKey: ['projects'] });
      if (created.id) setActiveProjectId(created.id);
      setNewProject({
        forgeKind: 'github',
        forgeInstance: 'github.com',
        forgeRepoId: '',
        defaultBranch: 'main',
        forgeSecretRef: '',
        localRepoPath: '',
      });
      pushToast('ok', `${t('settings.addRepository')}: ${created.forgeRepoId}`);
    } catch (error) {
      pushToast('err', error instanceof Error ? error.message : t('settings.saveFailed'));
    } finally {
      setSavingRepo(false);
    }
  }

  async function saveOrgSettings(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    setSavingOrgSettings(true);
    try {
      const settingsPayload: OrgSettingsDocument = {
        ...orgSettings,
        defaultLocale: locale,
      };
      const trimmedDefaultBackend = defaultBackend.trim();
      const trimmedDefaultModel = defaultModel.trim();
      const trimmedDefaultReviewerModel = orgSettings.defaultReviewerModel?.trim();
      if (trimmedDefaultBackend) {
        settingsPayload.defaultBackend = trimmedDefaultBackend;
      } else {
        delete settingsPayload.defaultBackend;
      }
      if (trimmedDefaultModel) {
        settingsPayload.defaultModel = trimmedDefaultModel;
      } else {
        delete settingsPayload.defaultModel;
      }
      if (trimmedDefaultReviewerModel) {
        settingsPayload.defaultReviewerModel = trimmedDefaultReviewerModel;
      } else {
        delete settingsPayload.defaultReviewerModel;
      }
      const nextSettings = await api.updateOrgSettings(settingsPayload);
      setOrgSettings(nextSettings);
      setDefaultBackend(nextSettings.defaultBackend ?? '');
      setDefaultModel(nextSettings.defaultModel ?? '');
      pushToast('ok', t('settings.saved'));
    } catch (error) {
      pushToast('err', error instanceof Error ? error.message : t('settings.saveFailed'));
    } finally {
      setSavingOrgSettings(false);
    }
  }

  async function saveProject(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    if (!editingProjectId) return;
    setProjectActionId(editingProjectId);
    try {
      await api.updateProject(editingProjectId, {
        ...projectDraft,
        forgeSecretRef: projectDraft.forgeSecretRef?.trim() || null,
        localRepoPath: projectDraft.localRepoPath?.trim() || null,
      });
      setEditingProjectId(null);
      setProjectDraft({});
      await queryClient.invalidateQueries({ queryKey: ['projects'] });
      pushToast('ok', t('settings.projectSaved'));
    } catch (error) {
      pushToast('err', error instanceof Error ? error.message : t('settings.projectSaveFailed'));
    } finally {
      setProjectActionId('');
    }
  }

  async function testProjectConnection(projectId: string): Promise<void> {
    setProjectActionId(projectId);
    try {
      const result = await api.testProjectConnection(projectId);
      setProjectTestResults((current) => ({ ...current, [projectId]: result }));
      pushToast(result.ok ? 'ok' : 'err', result.message);
    } catch (error) {
      pushToast('err', error instanceof Error ? error.message : t('settings.connectionFailed'));
    } finally {
      setProjectActionId('');
    }
  }

  async function removeProject(projectId: string): Promise<void> {
    setProjectActionId(projectId);
    try {
      await api.deleteProject(projectId);
      await queryClient.invalidateQueries({ queryKey: ['projects'] });
      pushToast('ok', t('settings.projectDeleted'));
    } catch (error) {
      pushToast('err', error instanceof Error ? error.message : t('settings.projectDeleteFailed'));
    } finally {
      setProjectActionId('');
    }
  }

  async function saveTracker(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    setSavingTracker(true);
    const input = {
      trackerKind: trackerDraft.trackerKind,
      name: trackerDraft.name.trim(),
      baseUrl: trackerDraft.baseUrl.trim(),
      secretRef: trackerDraft.secretRef.trim(),
      enabled: trackerDraft.enabled,
    };
    try {
      if (editingTrackerId) {
        await api.updateTracker(editingTrackerId, input);
      } else {
        await api.createTracker(input);
      }
      setEditingTrackerId(null);
      setTrackerDraft({ trackerKind: 'jira', name: '', baseUrl: '', secretRef: '', enabled: true });
      await queryClient.invalidateQueries({ queryKey: ['tracker-connections'] });
      pushToast('ok', t('settings.trackerSaved'));
    } catch (error) {
      pushToast('err', error instanceof Error ? error.message : t('settings.trackerSaveFailed'));
    } finally {
      setSavingTracker(false);
    }
  }

  async function testTracker(trackerId: string): Promise<void> {
    setTrackerActionId(trackerId);
    try {
      const result = await api.testTracker(trackerId);
      setTrackerTestResults((current) => ({ ...current, [trackerId]: result }));
      pushToast(result.ok ? 'ok' : 'err', result.message);
    } catch (error) {
      pushToast('err', error instanceof Error ? error.message : t('settings.connectionFailed'));
    } finally {
      setTrackerActionId('');
    }
  }

  async function removeTracker(trackerId: string): Promise<void> {
    setTrackerActionId(trackerId);
    try {
      await api.deleteTracker(trackerId);
      await queryClient.invalidateQueries({ queryKey: ['tracker-connections'] });
      pushToast('ok', t('settings.trackerDeleted'));
    } catch (error) {
      pushToast('err', error instanceof Error ? error.message : t('settings.trackerDeleteFailed'));
    } finally {
      setTrackerActionId('');
    }
  }

  function editTracker(tracker: TrackerConnection): void {
    setEditingTrackerId(tracker.id);
    setTrackerDraft({
      trackerKind: tracker.trackerKind,
      name: tracker.name,
      baseUrl: tracker.baseUrl,
      secretRef: tracker.secretRef,
      enabled: tracker.enabled,
    });
  }

  async function toggleTracker(tracker: TrackerConnection): Promise<void> {
    setTrackerActionId(tracker.id);
    try {
      await api.updateTracker(tracker.id, { enabled: !tracker.enabled });
      await queryClient.invalidateQueries({ queryKey: ['tracker-connections'] });
      pushToast('ok', t('settings.trackerSaved'));
    } catch (error) {
      pushToast('err', error instanceof Error ? error.message : t('settings.trackerSaveFailed'));
    } finally {
      setTrackerActionId('');
    }
  }

  function selectGatewayRoute(value: string): void {
    if (value === CUSTOM_GATEWAY_ROUTE_VALUE) {
      setGatewayRouteMode('custom');
      setRoutingDraft((current) => ({ ...current, gatewayRoute: '' }));
      return;
    }
    const gatewayRoute = value === DEFAULT_GATEWAY_ROUTE_VALUE ? '' : value;
    setGatewayRouteMode(deriveGatewayRouteSelection(gatewayRoutes, gatewayRoute));
    setRoutingDraft((current) => ({ ...current, gatewayRoute }));
  }

  function changeCustomGatewayRoute(value: string): void {
    setRoutingDraft((current) => ({ ...current, gatewayRoute: value }));
  }

  async function saveRoutingPreset(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    setSavingRouting(true);
    try {
      const preset: RoutingPreset = {
        id: `preset-${Date.now()}`,
        name: routingDraft.name.trim(),
        backend: routingDraft.backend.trim(),
        model: routingDraft.model.trim(),
        ...(routingDraft.reviewerBackend.trim()
          ? { reviewerBackend: routingDraft.reviewerBackend.trim() }
          : {}),
        ...(routingDraft.reviewerModel.trim()
          ? { reviewerModel: routingDraft.reviewerModel.trim() }
          : {}),
        ...(routingDraft.wireApi.trim() ? { wireApi: routingDraft.wireApi.trim() } : {}),
        ...(routingDraft.gatewayRoute.trim()
          ? { gatewayRoute: routingDraft.gatewayRoute.trim() }
          : {}),
      };
      const nextSettings = await api.updateOrgSettings({
        ...orgSettings,
        routingPresets: [...(orgSettings.routingPresets ?? []), preset],
      });
      setOrgSettings(nextSettings);
      setRoutingDraft({
        name: '',
        backend: 'codex',
        model: '',
        reviewerBackend: '',
        reviewerModel: '',
        wireApi: '',
        gatewayRoute: '',
      });
      setGatewayRouteMode('default');
      pushToast('ok', t('settings.routingPresetSaved'));
    } catch (error) {
      pushToast('err', error instanceof Error ? error.message : t('settings.routingPresetSaveFailed'));
    } finally {
      setSavingRouting(false);
    }
  }

  async function deleteRoutingPreset(id: string): Promise<void> {
    try {
      const nextSettings = await api.updateOrgSettings({
        ...orgSettings,
        routingPresets: (orgSettings.routingPresets ?? []).filter((preset) => preset.id !== id),
      });
      setOrgSettings(nextSettings);
      pushToast('ok', t('settings.routingPresetDeleted'));
    } catch (error) {
      pushToast('err', error instanceof Error ? error.message : t('settings.routingPresetDeleteFailed'));
    }
  }

  return (
    <div className="mx-auto w-full max-w-[1040px] px-6 py-6 space-y-4">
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
            <form onSubmit={(event) => void saveOrgSettings(event)} className="space-y-4">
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
                    {backendCapabilities.map((backend) => (
                      <option key={backend.id} value={backend.id}>
                        {backend.label}
                      </option>
                    ))}
                  </Select>
                </label>
                <ModelField
                  id="default-model-route"
                  label={t('settings.defaultModel')}
                  onChange={setDefaultModel}
                  placeholder={t('settings.modelPlaceholder')}
                  suggestions={defaultModelSuggestions}
                  value={defaultModel}
                />
                <ModelField
                  id="default-reviewer-model-route"
                  label={t('settings.defaultReviewerModel')}
                  onChange={(value) =>
                    setOrgSettings((current) => ({
                      ...current,
                      defaultReviewerModel: value,
                    }))
                  }
                  placeholder={t('settings.reviewerModelPlaceholder')}
                  suggestions={defaultModelSuggestions}
                  value={orgSettings.defaultReviewerModel ?? ''}
                />
              </div>
              <Button type="submit" variant="primary" loading={savingOrgSettings}>
                {t('settings.saveOrgSettings')}
              </Button>
            </form>
          </SettingsPanel>
        </>
      )}

      {activeSection === 'tokens' && (
        <>
          <SettingsPanel
            title={t('settings.personalTokens')}
            description={t('settings.tokenDescription')}
            action={<Badge variant="attested">{t('settings.tokenMemoryOnly')}</Badge>}
          >
            <form onSubmit={(event) => void handleCreateToken(event)} className="space-y-4">
              <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                <label className="block">
                  <span className="mb-1.5 block text-[12px] font-medium text-[var(--text-secondary)]">
                    {t('settings.tokenName')}
                  </span>
                  <Input
                    value={newToken.name}
                    onChange={(event) =>
                      setNewToken((current) => ({ ...current, name: event.target.value }))
                    }
                    required
                  />
                </label>
                <label className="block">
                  <span className="mb-1.5 block text-[12px] font-medium text-[var(--text-secondary)]">
                    {t('settings.tokenRole')}
                  </span>
                  <Select
                    value={newToken.role}
                    onChange={(event) =>
                      setNewToken((current) => ({
                        ...current,
                        role: event.target.value as AccountRole,
                      }))
                    }
                  >
                    {accountRoles.map((role) => (
                      <option key={role} value={role}>
                        {formatEnum('memberRole', role)}
                      </option>
                    ))}
                  </Select>
                </label>
                <label className="block">
                  <span className="mb-1.5 block text-[12px] font-medium text-[var(--text-secondary)]">
                    {t('settings.tokenExpiresOptional')}
                  </span>
                  <Input
                    type="datetime-local"
                    value={newToken.expiresAt}
                    onChange={(event) =>
                      setNewToken((current) => ({ ...current, expiresAt: event.target.value }))
                    }
                  />
                </label>
              </div>
              <Button type="submit" variant="primary" loading={creatingToken}>
                <KeyRound className="h-3.5 w-3.5" />
                {t('settings.createToken')}
              </Button>
            </form>
          </SettingsPanel>

          {createdToken && (
            <section
              aria-live="polite"
              className="rounded-[var(--radius-md)] border border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] p-4"
            >
              <div className="flex items-start justify-between gap-4">
                <div>
                  <div className="text-[13px] font-semibold text-[var(--status-warning-fg)]">
                    {t('settings.tokenCreatedOnce')}
                  </div>
                  <code className="mt-2 block break-all rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-recessed)] px-3 py-2 text-[12px] text-[var(--text-primary)]">
                    {createdToken}
                  </code>
                </div>
                <Button variant="ghost" size="xs" onClick={() => setCreatedToken(null)}>
                  {t('common.dismiss')}
                </Button>
              </div>
              <Button
                variant="secondary"
                size="sm"
                className="mt-3"
                onClick={() => void copyCreatedToken()}
              >
                <Copy className="h-3.5 w-3.5" />
                {t('settings.copyToken')}
              </Button>
            </section>
          )}

          <SettingsPanel
            title={t('settings.tokenTable')}
            description={t('settings.tokenMemoryOnly')}
            action={
              <Badge variant="info">
                {t('common.itemCount', { count: tokensQuery.data?.length ?? 0 })}
              </Badge>
            }
          >
            {tokensQuery.isLoading ? (
              <div className="py-8 text-center text-[13px] text-[var(--text-muted)]">
                {t('common.loading')}
              </div>
            ) : tokensQuery.data?.length ? (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[720px] text-left">
                  <thead>
                    <tr
                      className={cn(
                        'border-b border-[var(--border-default)] text-[12px] text-[var(--text-muted)]',
                        !isZh && 'uppercase tracking-[0.04em]',
                      )}
                    >
                      <th className="px-3 py-2">{t('settings.tokenName')}</th>
                      <th className="px-3 py-2">{t('settings.tokenRole')}</th>
                      <th className="px-3 py-2">{t('settings.tokenStatus')}</th>
                      <th className="px-3 py-2">{t('settings.tokenLastUsed')}</th>
                      <th className="px-3 py-2 text-right">{t('common.actions')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {tokensQuery.data.map((token) => {
                      const expired = Boolean(
                        token.expiresAt && new Date(token.expiresAt).getTime() <= Date.now(),
                      );
                      const status = token.revokedAt
                        ? t('settings.tokenRevoked')
                        : expired
                          ? t('settings.tokenExpired')
                          : t('settings.tokenActive');
                      return (
                        <tr key={token.id} className="border-b border-[var(--border-subtle)] last:border-b-0">
                          <td className="px-3 py-3 text-[13px] font-medium text-[var(--text-primary)]">
                            {token.name}
                          </td>
                          <td className="px-3 py-3 text-[12px] text-[var(--text-secondary)]">
                            {formatEnum('memberRole', token.role)}
                          </td>
                          <td className="px-3 py-3">
                            <Badge variant={token.revokedAt || expired ? 'neutral' : 'success'}>
                              {status}
                            </Badge>
                          </td>
                          <td className="px-3 py-3 font-mono-tabular text-[12px] text-[var(--text-muted)]">
                            {token.lastUsedAt
                              ? new Date(token.lastUsedAt).toLocaleString(locale)
                              : t('common.none')}
                          </td>
                          <td className="px-3 py-3 text-right">
                            <Button
                              variant="danger"
                              size="xs"
                              disabled={Boolean(token.revokedAt)}
                              loading={tokenActionId === token.id}
                              onClick={() => void revokeToken(token.id)}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              {t('settings.revokeToken')}
                            </Button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="py-8 text-center text-[13px] text-[var(--text-muted)]">
                {tokensQuery.error instanceof Error
                  ? tokensQuery.error.message
                  : t('settings.noTokens')}
              </div>
            )}
          </SettingsPanel>
        </>
      )}

      {activeSection === 'repos' && (
        <>
          <SettingsPanel
            title={t('settings.repositories')}
            description={t('settings.repositoryDescription')}
            action={<Badge variant="info">{t('common.itemCount', { count: projects.length })}</Badge>}
          >
            <div className="space-y-2">
              {projects.map((project) => {
                const testResult = projectTestResults[project.id];
                return (
                  <div
                    key={project.id}
                    className="rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-recessed)] px-3.5 py-3"
                  >
                    <div className="flex items-center justify-between gap-4">
                      <div className="min-w-0">
                        <div className="truncate text-[13px] font-medium text-[var(--text-primary)]">
                          {project.forgeRepoId}
                        </div>
                        <div className="truncate font-mono-tabular text-[12px] text-[var(--text-muted)]">
                          {formatEnum('forgeKind', project.forgeKind)} · {project.forgeInstance} ·{' '}
                          {project.defaultBranch}
                        </div>
                      </div>
                      <div className="flex shrink-0 flex-wrap justify-end gap-1.5">
                        <Button size="xs" variant="ghost" onClick={() => setActiveProjectId(project.id)}>
                          {t('common.select')}
                        </Button>
                        <Button
                          size="xs"
                          variant="secondary"
                          onClick={() => {
                            setEditingProjectId(project.id);
                            setProjectDraft({
                              forgeInstance: project.forgeInstance,
                              forgeRepoId: project.forgeRepoId,
                              defaultBranch: project.defaultBranch,
                              forgeSecretRef: project.forgeSecretRef ?? '',
                              localRepoPath: project.localRepoPath ?? '',
                            });
                          }}
                        >
                          {t('common.edit')}
                        </Button>
                        <Button
                          size="xs"
                          variant="secondary"
                          loading={projectActionId === project.id}
                          onClick={() => void testProjectConnection(project.id)}
                        >
                          <RefreshCw className="h-3 w-3" />
                          {t('settings.testConnection')}
                        </Button>
                        <Button
                          size="xs"
                          variant="danger"
                          loading={projectActionId === project.id}
                          onClick={() => void removeProject(project.id)}
                        >
                          <Trash2 className="h-3 w-3" />
                          {t('common.delete')}
                        </Button>
                      </div>
                    </div>

                    {testResult && (
                      <div
                        className={`mt-3 rounded-[var(--radius-sm)] border px-3 py-2 text-[12px] ${
                          testResult.ok
                            ? 'border-[var(--status-success-border)] bg-[var(--status-success-bg)] text-[var(--status-success-fg)]'
                            : 'border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] text-[var(--status-danger-fg)]'
                        }`}
                      >
                        <div className="font-medium">
                          {testResult.ok ? t('settings.connectionVerified') : t('settings.connectionFailed')}
                        </div>
                        <div className="mt-1 font-mono-tabular">
                          {t('settings.connectionLatency')}: {testResult.latencyMs}ms ·{' '}
                          {t('common.headSha')}: {testResult.headSha || t('common.notAvailable')}
                        </div>
                        <div className="mt-0.5">{testResult.message}</div>
                      </div>
                    )}

                    {editingProjectId === project.id && (
                      <form
                        onSubmit={(event) => void saveProject(event)}
                        className="mt-3 grid grid-cols-1 gap-3 border-t border-[var(--border-subtle)] pt-3 md:grid-cols-2"
                      >
                        <label className="block">
                          <span className="mb-1 block text-[12px] text-[var(--text-secondary)]">
                            {t('settings.forgeInstance')}
                          </span>
                          <Input
                            value={projectDraft.forgeInstance ?? ''}
                            onChange={(event) =>
                              setProjectDraft((current) => ({
                                ...current,
                                forgeInstance: event.target.value,
                              }))
                            }
                            required
                          />
                        </label>
                        <label className="block">
                          <span className="mb-1 block text-[12px] text-[var(--text-secondary)]">
                            {t('settings.repositoryId')}
                          </span>
                          <Input
                            value={projectDraft.forgeRepoId ?? ''}
                            onChange={(event) =>
                              setProjectDraft((current) => ({
                                ...current,
                                forgeRepoId: event.target.value,
                              }))
                            }
                            required
                          />
                        </label>
                        <label className="block">
                          <span className="mb-1 block text-[12px] text-[var(--text-secondary)]">
                            {t('settings.defaultBranch')}
                          </span>
                          <Input
                            value={projectDraft.defaultBranch ?? ''}
                            onChange={(event) =>
                              setProjectDraft((current) => ({
                                ...current,
                                defaultBranch: event.target.value,
                              }))
                            }
                            required
                          />
                        </label>
                        <label className="block">
                          <span className="mb-1 block text-[12px] text-[var(--text-secondary)]">
                            {t('settings.forgeSecretRef')}
                          </span>
                          <Input
                            value={projectDraft.forgeSecretRef ?? ''}
                            onChange={(event) =>
                              setProjectDraft((current) => ({
                                ...current,
                                forgeSecretRef: event.target.value,
                              }))
                            }
                            placeholder="env://FORGE_TOKEN"
                            pattern="^(env|vault|kms)://[^\s]+$"
                          />
                        </label>
                        <label className="block md:col-span-2">
                          <span className="mb-1 block text-[12px] text-[var(--text-secondary)]">
                            {t('settings.localRepositoryPath')}
                          </span>
                          <Input
                            value={projectDraft.localRepoPath ?? ''}
                            onChange={(event) =>
                              setProjectDraft((current) => ({
                                ...current,
                                localRepoPath: event.target.value,
                              }))
                            }
                            placeholder="/workspace/repo"
                          />
                        </label>
                        <div className="flex gap-2 md:col-span-2">
                          <Button
                            type="submit"
                            size="sm"
                            variant="primary"
                            loading={projectActionId === project.id}
                          >
                            {t('settings.saveProject')}
                          </Button>
                          <Button size="sm" variant="secondary" onClick={() => setEditingProjectId(null)}>
                            {t('common.cancel')}
                          </Button>
                        </div>
                      </form>
                    )}
                  </div>
                );
              })}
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
                  {t('settings.forgeSecretRef')}
                </span>
                <Input
                  value={newProject.forgeSecretRef}
                  onChange={(event) =>
                    setNewProject({ ...newProject, forgeSecretRef: event.target.value })
                  }
                  placeholder="env://FORGE_TOKEN"
                  pattern="^(env|vault|kms)://[^\s]+$"
                />
                <span className="mt-1 block text-[11px] text-[var(--text-muted)]">
                  {t('settings.secretRefHelp')}
                </span>
              </label>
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
          action={
            <Badge variant="info">
              {t('common.itemCount', { count: trackersQuery.data?.length ?? 0 })}
            </Badge>
          }
        >
          <form onSubmit={(event) => void saveTracker(event)} className="space-y-4">
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <label className="block">
                <span className="mb-1.5 block text-[12px] font-medium text-[var(--text-secondary)]">
                  {t('settings.integrationKind')}
                </span>
                <Select
                  value={trackerDraft.trackerKind}
                  onChange={(event) =>
                    setTrackerDraft((current) => ({
                      ...current,
                      trackerKind: event.target.value as TrackerKind,
                    }))
                  }
                >
                  <option value="jira">Jira</option>
                  <option value="linear">Linear</option>
                  <option value="github">GitHub</option>
                  <option value="gitlab">GitLab</option>
                  <option value="gitea">Gitea</option>
                </Select>
              </label>
              <label className="block">
                <span className="mb-1.5 block text-[12px] font-medium text-[var(--text-secondary)]">
                  {t('settings.integrationName')}
                </span>
                <Input
                  value={trackerDraft.name}
                  onChange={(event) =>
                    setTrackerDraft((current) => ({ ...current, name: event.target.value }))
                  }
                  required
                />
              </label>
              <label className="block">
                <span className="mb-1.5 block text-[12px] font-medium text-[var(--text-secondary)]">
                  {t('settings.baseUrl')}
                </span>
                <Input
                  type="url"
                  value={trackerDraft.baseUrl}
                  onChange={(event) =>
                    setTrackerDraft((current) => ({ ...current, baseUrl: event.target.value }))
                  }
                  placeholder="https://issues.example.test"
                  required
                />
              </label>
              <label className="block">
                <span className="mb-1.5 block text-[12px] font-medium text-[var(--text-secondary)]">
                  {t('settings.secretRef')}
                </span>
                <Input
                  value={trackerDraft.secretRef}
                  onChange={(event) =>
                    setTrackerDraft((current) => ({ ...current, secretRef: event.target.value }))
                  }
                  placeholder="env://JIRA_TOKEN"
                  pattern="^(env|vault|kms)://[^\s]+$"
                  required
                />
                <span className="mt-1 block text-[11px] text-[var(--text-muted)]">
                  {t('settings.secretRefHelp')}
                </span>
              </label>
            </div>
            <div className="flex items-center justify-between gap-3">
              <label className="flex items-center gap-2 text-[12px] text-[var(--text-secondary)]">
                <input
                  type="checkbox"
                  checked={trackerDraft.enabled}
                  onChange={(event) =>
                    setTrackerDraft((current) => ({ ...current, enabled: event.target.checked }))
                  }
                />
                {t('settings.trackerEnabled')}
              </label>
              <div className="flex gap-2">
                {editingTrackerId && (
                  <Button
                    variant="secondary"
                    onClick={() => {
                      setEditingTrackerId(null);
                      setTrackerDraft({
                        trackerKind: 'jira',
                        name: '',
                        baseUrl: '',
                        secretRef: '',
                        enabled: true,
                      });
                    }}
                  >
                    {t('common.cancel')}
                  </Button>
                )}
                <Button type="submit" variant="primary" loading={savingTracker}>
                  <Plus className="h-3.5 w-3.5" />
                  {editingTrackerId ? t('settings.saveTracker') : t('settings.addTracker')}
                </Button>
              </div>
            </div>
          </form>

          <div className="mt-5 space-y-2">
            {trackersQuery.data?.map((tracker) => {
              const testResult = trackerTestResults[tracker.id];
              return (
                <div
                  key={tracker.id}
                  className="rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-recessed)] p-3.5"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-[13px] font-medium text-[var(--text-primary)]">
                          {tracker.name}
                        </span>
                        <Badge variant={tracker.enabled ? 'success' : 'neutral'}>
                          {tracker.enabled ? t('common.enabled') : t('common.disabled')}
                        </Badge>
                      </div>
                      <div className="mt-1 truncate text-[12px] text-[var(--text-secondary)]">
                        {tracker.trackerKind} · {tracker.baseUrl}
                      </div>
                      <code className="mt-1 block truncate text-[11px] text-[var(--text-muted)]">
                        {tracker.secretRef}
                      </code>
                    </div>
                    <div className="flex shrink-0 flex-wrap justify-end gap-1.5">
                      <Button size="xs" variant="secondary" onClick={() => editTracker(tracker)}>
                        {t('common.edit')}
                      </Button>
                      <Button
                        size="xs"
                        variant="secondary"
                        loading={trackerActionId === tracker.id}
                        onClick={() => void testTracker(tracker.id)}
                      >
                        {t('settings.testConnection')}
                      </Button>
                      <Button
                        size="xs"
                        variant="secondary"
                        loading={trackerActionId === tracker.id}
                        onClick={() => void toggleTracker(tracker)}
                      >
                        {tracker.enabled ? t('settings.disable') : t('settings.enable')}
                      </Button>
                      <Button
                        size="xs"
                        variant="danger"
                        loading={trackerActionId === tracker.id}
                        onClick={() => void removeTracker(tracker.id)}
                      >
                        <Trash2 className="h-3 w-3" />
                        {t('common.delete')}
                      </Button>
                    </div>
                  </div>
                  {testResult && (
                    <div
                      className={`mt-2 text-[12px] ${
                        testResult.ok
                          ? 'text-[var(--status-success-fg)]'
                          : 'text-[var(--status-danger-fg)]'
                      }`}
                    >
                      {testResult.ok
                        ? t('settings.connectionVerified')
                        : t('settings.connectionFailed')}
                      · {testResult.latencyMs}ms · {testResult.message}
                    </div>
                  )}
                </div>
              );
            })}
            {!trackersQuery.data?.length && (
              <div
                className="rounded-[var(--radius-sm)] border border-dashed border-[var(--border-default)] px-4 py-6 text-center text-[13px] text-[var(--text-muted)]"
              >
                {t('settings.noTrackers')}
              </div>
            )}
          </div>
        </SettingsPanel>
      )}

      {activeSection === 'models' && (
        <>
          <SettingsPanel
            title={t('settings.routingPresets')}
            description={t('settings.modelRoutingDescription')}
            action={<Badge variant="attested">{t('settings.credentialBoundary')}</Badge>}
          >
            <div className="overflow-x-auto">
              <table className="w-full min-w-[900px] text-left">
                <thead>
                  <tr
                    className={cn(
                      'border-b border-[var(--border-default)] text-[12px] text-[var(--text-muted)]',
                      !isZh && 'uppercase tracking-[0.04em]',
                    )}
                  >
                    <th className="px-3 py-2">{t('common.name')}</th>
                    <th className="px-3 py-2">{t('settings.coderBackend')}</th>
                    <th className="px-3 py-2">{t('settings.modelRoute')}</th>
                    <th className="px-3 py-2">{t('settings.reviewerBackend')}</th>
                    <th className="px-3 py-2">{t('settings.reviewerRoute')}</th>
                    <th className="px-3 py-2">{t('settings.wireApi')}</th>
                    <th className="px-3 py-2">{t('settings.gatewayRoute')}</th>
                    <th className="px-3 py-2 text-right">{t('common.actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {(orgSettings.routingPresets ?? []).map((preset) => (
                    <tr
                      key={preset.id}
                      className="border-b border-[var(--border-subtle)] last:border-b-0"
                    >
                      <td className="px-3 py-3 text-[13px] font-medium text-[var(--text-primary)]">
                        {preset.name}
                      </td>
                      <td className="px-3 py-3 font-mono-tabular text-[12px]">{preset.backend}</td>
                      <td className="px-3 py-3 font-mono-tabular text-[12px]">{preset.model}</td>
                      <td className="px-3 py-3 font-mono-tabular text-[12px]">
                        {preset.reviewerBackend || '—'}
                      </td>
                      <td className="px-3 py-3 font-mono-tabular text-[12px]">
                        {preset.reviewerModel || '—'}
                      </td>
                      <td className="px-3 py-3 font-mono-tabular text-[12px]">
                        {preset.wireApi || '—'}
                      </td>
                      <td className="px-3 py-3 font-mono-tabular text-[12px]">
                        {preset.gatewayRoute || '—'}
                      </td>
                      <td className="px-3 py-3 text-right">
                        <Button
                          size="xs"
                          variant="danger"
                          onClick={() => void deleteRoutingPreset(preset.id)}
                        >
                          <Trash2 className="h-3 w-3" />
                          {t('common.delete')}
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {(orgSettings.routingPresets ?? []).length === 0 && (
              <div className="py-6 text-center text-[13px] text-[var(--text-muted)]">
                {t('settings.noRoutingPresets')}
              </div>
            )}
          </SettingsPanel>

          <SettingsPanel
            title={t('settings.addRoutingPreset')}
            description={t('settings.zeroSecretRouting')}
          >
            <form onSubmit={(event) => void saveRoutingPreset(event)} className="space-y-4">
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <label className="block">
                  <span className="mb-1.5 block text-[12px] text-[var(--text-secondary)]">
                    {t('common.name')}
                  </span>
                  <Input
                    value={routingDraft.name}
                    onChange={(event) =>
                      setRoutingDraft((current) => ({ ...current, name: event.target.value }))
                    }
                    required
                  />
                </label>
                <label className="block">
                  <span className="mb-1.5 block text-[12px] text-[var(--text-secondary)]">
                    {t('settings.coderBackend')}
                  </span>
                  <Select
                    value={routingDraft.backend}
                    onChange={(event) =>
                      setRoutingDraft((current) => ({ ...current, backend: event.target.value }))
                    }
                    required
                  >
                    {backendCapabilities.map((backend) => (
                      <option key={backend.id} value={backend.id}>
                        {backend.label}
                      </option>
                    ))}
                  </Select>
                </label>
                <ModelField
                  hint={t('settings.customModelHint')}
                  id="routing-model-route"
                  label={t('settings.modelRoute')}
                  onChange={(value) =>
                    setRoutingDraft((current) => ({ ...current, model: value }))
                  }
                  placeholder={t('settings.modelPlaceholder')}
                  quickPicksLabel={t('settings.recommendedModels')}
                  required
                  showQuickPicks
                  suggestions={routingModelSuggestions}
                  value={routingDraft.model}
                />
                <label className="block">
                  <span className="mb-1.5 block text-[12px] text-[var(--text-secondary)]">
                    {t('settings.reviewerBackend')}
                  </span>
                  <Select
                    value={routingDraft.reviewerBackend}
                    onChange={(event) =>
                      setRoutingDraft((current) => ({
                        ...current,
                        reviewerBackend: event.target.value,
                      }))
                    }
                  >
                    <option value="">{t('settings.sameAsCodingBackend')}</option>
                    {backendCapabilities.map((backend) => (
                      <option key={backend.id} value={backend.id}>
                        {backend.label}
                      </option>
                    ))}
                  </Select>
                </label>
                <ModelField
                  hint={t('settings.customModelHint')}
                  id="routing-reviewer-model-route"
                  label={t('settings.reviewerRoute')}
                  onChange={(value) =>
                    setRoutingDraft((current) => ({ ...current, reviewerModel: value }))
                  }
                  placeholder={t('settings.reviewerModelPlaceholder')}
                  quickPicksLabel={t('settings.recommendedModels')}
                  showQuickPicks
                  suggestions={reviewerModelSuggestions}
                  value={routingDraft.reviewerModel}
                />
                <label className="block">
                  <span className="mb-1.5 block text-[12px] text-[var(--text-secondary)]">
                    {t('settings.wireApi')}
                  </span>
                  <Select
                    value={routingDraft.wireApi}
                    onChange={(event) =>
                      setRoutingDraft((current) => ({ ...current, wireApi: event.target.value }))
                    }
                  >
                    <option value="">{t('common.default')}</option>
                    <option value="responses">responses</option>
                    <option value="chat">chat</option>
                  </Select>
                  <span className="mt-1 block text-[11px] text-[var(--text-muted)]">
                    {selectedRoutingBackend?.supportsWireApi === false
                      ? t('settings.wireApiNotSupported')
                      : t('settings.wireApiHint')}
                  </span>
                </label>
                <div className="block md:col-span-2">
                  <div className="mb-1.5 flex items-center justify-between gap-3">
                    <label
                      className="text-[12px] text-[var(--text-secondary)]"
                      htmlFor="routing-gateway-route"
                    >
                      {t('settings.gatewayRoute')}
                    </label>
                    <Badge
                      variant={
                        runtimeCapabilities.gateway.reachable
                          ? 'success'
                          : runtimeCapabilities.gateway.configured
                            ? 'warning'
                            : 'neutral'
                      }
                    >
                      {runtimeCapabilitiesQuery.isLoading
                        ? t('settings.gatewayStatusChecking')
                        : runtimeCapabilities.gateway.reachable
                          ? t('settings.gatewayStatusReachable')
                          : runtimeCapabilities.gateway.configured
                            ? t('settings.gatewayStatusUnreachable')
                            : t('settings.gatewayStatusUnconfigured')}
                    </Badge>
                  </div>
                  <Select
                    id="routing-gateway-route"
                    onChange={(event) => selectGatewayRoute(event.target.value)}
                    value={
                      gatewayRouteMode === 'custom'
                        ? CUSTOM_GATEWAY_ROUTE_VALUE
                        : gatewayRouteMode === 'route'
                          ? routingDraft.gatewayRoute
                          : DEFAULT_GATEWAY_ROUTE_VALUE
                    }
                  >
                    <option value={DEFAULT_GATEWAY_ROUTE_VALUE}>
                      {t('settings.gatewayRouteDefault')}
                    </option>
                    {gatewayRoutes.map((route) => (
                      <option key={route.id} value={route.id}>
                        {route.id} · {route.protocol}
                      </option>
                    ))}
                    <option value={CUSTOM_GATEWAY_ROUTE_VALUE}>
                      {t('settings.gatewayRouteCustom')}
                    </option>
                  </Select>
                  {gatewayRouteMode === 'custom' && (
                    <Input
                      className="mt-2"
                      onChange={(event) => changeCustomGatewayRoute(event.target.value)}
                      placeholder={t('settings.gatewayRouteCustomPlaceholder')}
                      value={routingDraft.gatewayRoute}
                    />
                  )}
                </div>
              </div>
              <Button type="submit" variant="primary" loading={savingRouting}>
                <Plus className="h-3.5 w-3.5" />
                {t('settings.createRoutingPreset')}
              </Button>
            </form>
          </SettingsPanel>
        </>
      )}

      {activeSection === 'templates' && <TemplatesPage embedded />}

      {activeSection === 'capacity' && <CapacityPage embedded />}

      {activeSection === 'members' && (
        <>
          <SettingsPanel
            title={t('settings.addMember')}
            description={t('settings.membersDescription')}
          >
            <form onSubmit={(event) => void addMember(event)} className="space-y-4">
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <label className="block">
                  <span className="mb-1.5 block text-[12px] font-medium text-[var(--text-secondary)]">
                    {t('settings.memberEmail')}
                  </span>
                  <Input
                    type="email"
                    autoComplete="email"
                    value={newMember.email}
                    onChange={(event) =>
                      setNewMember((current) => ({ ...current, email: event.target.value }))
                    }
                    required
                  />
                </label>
                <label className="block">
                  <span className="mb-1.5 block text-[12px] font-medium text-[var(--text-secondary)]">
                    {t('settings.memberDisplayName')}
                  </span>
                  <Input
                    autoComplete="name"
                    value={newMember.displayName}
                    onChange={(event) =>
                      setNewMember((current) => ({ ...current, displayName: event.target.value }))
                    }
                    required
                  />
                </label>
                <label className="block">
                  <span className="mb-1.5 block text-[12px] font-medium text-[var(--text-secondary)]">
                    {t('settings.memberPassword')}
                  </span>
                  <Input
                    type="password"
                    autoComplete="new-password"
                    value={newMember.password}
                    onChange={(event) =>
                      setNewMember((current) => ({ ...current, password: event.target.value }))
                    }
                  />
                </label>
                <label className="block">
                  <span className="mb-1.5 block text-[12px] font-medium text-[var(--text-secondary)]">
                    {t('settings.memberRole')}
                  </span>
                  <Select
                    value={newMember.role}
                    onChange={(event) =>
                      setNewMember((current) => ({
                        ...current,
                        role: event.target.value as AccountRole,
                      }))
                    }
                  >
                    {accountRoles.map((role) => (
                      <option key={role} value={role}>
                        {formatEnum('memberRole', role)}
                      </option>
                    ))}
                  </Select>
                </label>
              </div>
              <Button type="submit" variant="primary" loading={addingMember}>
                <UserPlus className="h-3.5 w-3.5" />
                {t('settings.inviteMember')}
              </Button>
            </form>
          </SettingsPanel>

          <SettingsPanel
            title={t('settings.members')}
            description={t('settings.membersDescription')}
            action={
              <Badge variant="info">
                {t('settings.memberCount', { count: membersQuery.data?.length ?? 0 })}
              </Badge>
            }
          >
            {membersQuery.isLoading ? (
              <div className="py-8 text-center text-[13px] text-[var(--text-muted)]">
                {t('common.loading')}
              </div>
            ) : membersQuery.data?.length ? (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[720px] text-left">
                  <thead>
                    <tr
                      className={cn(
                        'border-b border-[var(--border-default)] text-[12px] text-[var(--text-muted)]',
                        !isZh && 'uppercase tracking-[0.04em]',
                      )}
                    >
                      <th className="px-3 py-2">{t('settings.memberUser')}</th>
                      <th className="px-3 py-2">{t('settings.memberEmail')}</th>
                      <th className="px-3 py-2">{t('settings.memberRole')}</th>
                      <th className="px-3 py-2 text-right">{t('common.actions')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {membersQuery.data.map((member) => (
                      <tr
                        key={member.userId}
                        className="border-b border-[var(--border-subtle)] last:border-b-0"
                      >
                        <td className="px-3 py-3 text-[13px] font-medium text-[var(--text-primary)]">
                          {member.user?.displayName ?? member.userId}
                        </td>
                        <td className="px-3 py-3 text-[12px] text-[var(--text-secondary)]">
                          {member.user?.email ?? t('common.unknown')}
                        </td>
                        <td className="px-3 py-3">
                          <Select
                            aria-label={t('settings.changeRole')}
                            value={member.role}
                            disabled={memberActionId === member.userId}
                            onChange={(event) =>
                              void changeMemberRole(
                                member.userId,
                                event.target.value as AccountRole,
                              )
                            }
                          >
                            {accountRoles.map((role) => (
                              <option key={role} value={role}>
                                {formatEnum('memberRole', role)}
                              </option>
                            ))}
                          </Select>
                        </td>
                        <td className="px-3 py-3 text-right">
                          <Button
                            variant="danger"
                            size="xs"
                            loading={memberActionId === member.userId}
                            onClick={() => void removeMember(member.userId)}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            {t('settings.removeMember')}
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="py-8 text-center text-[13px] text-[var(--text-muted)]">
                {membersQuery.error instanceof Error
                  ? membersQuery.error.message
                  : t('settings.noMembers')}
              </div>
            )}
          </SettingsPanel>
        </>
      )}

      {activeSection === 'auth' && (
        <>
          <SettingsPanel
            title={t('settings.auth')}
            description={t('settings.authDescription')}
            action={
              <Badge variant={accountAuthMode === 'oidc' ? 'attested' : 'neutral'}>
                {formatEnum('authMode', accountAuthMode)}
              </Badge>
            }
          >
            <div className="space-y-1">
              <DetailRow label={t('settings.authMode')} value={formatEnum('authMode', accountAuthMode)} />
              <DetailRow label={t('settings.currentUser')} value={user?.displayName ?? auth?.subject ?? t('common.unknown')} />
              <DetailRow label={t('settings.userEmail')} value={user?.email ?? t('common.unknown')} />
              <DetailRow label={t('auth.organization')} value={auth?.orgId ?? t('common.none')} />
              <DetailRow
                label={t('settings.membershipRole')}
                value={membershipRole ? formatEnum('memberRole', membershipRole) : t('common.none')}
              />
              <DetailRow
                label={t('auth.roles')}
                value={
                  auth?.roles.length
                    ? auth.roles.map((role) => formatEnum('memberRole', role)).join(', ')
                    : t('common.none')
                }
              />
              <DetailRow
                label={t('settings.oidcVerifier')}
                value={authStatus?.oidc.verifierConfigured ? t('settings.configured') : t('settings.notConfigured')}
              />
              <DetailRow
                label={t('settings.oidcBrowser')}
                value={authStatus?.oidc.browserConfigured ? t('settings.configured') : t('settings.notConfigured')}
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
              {accountAuthMode !== 'dev' && (
                <Button
                  variant="danger"
                  loading={signingOut}
                  onClick={() => void signOut()}
                >
                  {t('auth.signOut')}
                </Button>
              )}
            </div>
          </SettingsPanel>
        </>
      )}
    </div>
  );
}
