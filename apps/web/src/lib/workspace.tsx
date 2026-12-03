import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { connectSseStream, createApiClient } from './api';
import { useAuth } from './auth';
import type { LiveLogEntry, Project, RunSummary, WorkflowTemplate } from './types';

export const SETTINGS_SECTIONS = [
  'general',
  'tokens',
  'repos',
  'integrations',
  'models',
  'templates',
  'capacity',
  'members',
  'auth',
] as const;

export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];
export type LegacySettingsTab = 'appearance' | 'auth' | 'repos' | 'defaults';
export type SettingsNavigationTarget = SettingsSection | LegacySettingsTab;

export const LEGACY_ROUTE_REDIRECTS = {
  '/': '/runs',
  '/fleet': '/runs',
  '/reviews': '/inbox',
  '/templates': '/settings/templates',
  '/capacity': '/settings/capacity',
} as const;

export function resolveSettingsPath(
  section: SettingsNavigationTarget = 'general',
): string {
  const resolvedSection: SettingsSection =
    section === 'appearance' || section === 'defaults' ? 'general' : section;
  return `/settings/${resolvedSection}`;
}

export function resolveLegacyRoute(pathname: string): string | null {
  const normalizedPath = pathname !== '/' ? pathname.replace(/\/+$/, '') : pathname;
  return LEGACY_ROUTE_REDIRECTS[
    normalizedPath as keyof typeof LEGACY_ROUTE_REDIRECTS
  ] ?? null;
}

interface WorkspaceContextValue {
  api: ReturnType<typeof createApiClient>;
  projects: Project[];
  projectsLoading: boolean;
  activeProjectId: string | null;
  activeProject: Project | null;
  setActiveProjectId: (id: string | null) => void;
  runs: RunSummary[];
  runsLoading: boolean;
  templates: WorkflowTemplate[];
  sseConnected: boolean;
  runLiveStage: Record<string, string>;
  getRunLogs: (runId: string) => LiveLogEntry[];
  settingsOpen: boolean;
  setSettingsOpen: (open: boolean) => void;
  settingsTab: SettingsNavigationTarget;
  openSettings: (tab?: SettingsNavigationTarget) => void;
  commandOpen: boolean;
  setCommandOpen: (open: boolean) => void;
  defaultBackend: string;
  setDefaultBackend: (val: string) => void;
  defaultModel: string;
  setDefaultModel: (val: string) => void;
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);
const MAX_LOGS_PER_RUN = 2000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseSseEventEnvelope(raw: string): Record<string, unknown> {
  try {
    const envelope: unknown = JSON.parse(raw);
    if (!isRecord(envelope)) return {};
    return isRecord(envelope.payload) ? envelope.payload : envelope;
  } catch {
    return {};
  }
}

export function WorkspaceProvider({ children }: { children: React.ReactNode }): React.ReactElement {
  const { auth, requiresLogin, getAuthHeaders, notifyUnauthorized } = useAuth();
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const api = useMemo(
    () => createApiClient(getAuthHeaders, notifyUnauthorized),
    [getAuthHeaders, notifyUnauthorized],
  );

  const [activeProjectId, setActiveProjectIdState] = useState<string | null>(() => {
    try {
      return localStorage.getItem('aidevos_active_project');
    } catch {
      return null;
    }
  });

  const [sseConnected, setSseConnected] = useState(false);
  const [runLiveStage, setRunLiveStage] = useState<Record<string, string>>({});
  const [logsByRun, setLogsByRun] = useState<Record<string, LiveLogEntry[]>>({});
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsNavigationTarget>('general');
  const [commandOpen, setCommandOpen] = useState(false);
  const [defaultBackend, setDefaultBackend] = useState('');
  const [defaultModel, setDefaultModel] = useState('');

  const enabled = Boolean(auth && !requiresLogin);

  const projectsQuery = useQuery({
    queryKey: ['projects'],
    queryFn: () => api.listProjects(),
    enabled,
    staleTime: 30_000,
  });

  const runsQuery = useQuery({
    queryKey: ['runs'],
    queryFn: () => api.listRuns(),
    enabled,
    refetchInterval: sseConnected ? false : 8_000,
  });

  const templatesQuery = useQuery({
    queryKey: ['templates'],
    queryFn: () => api.listTemplates(),
    enabled,
    staleTime: 60_000,
  });

  const projects = projectsQuery.data ?? [];
  const runs = runsQuery.data ?? [];
  const templates = templatesQuery.data ?? [];

  const resolvedProjectId = useMemo(() => {
    if (activeProjectId && projects.some((p) => p.id === activeProjectId)) {
      return activeProjectId;
    }
    return projects[0]?.id ?? null;
  }, [activeProjectId, projects]);

  const activeProject = useMemo(
    () => projects.find((p) => p.id === resolvedProjectId) ?? null,
    [projects, resolvedProjectId],
  );

  const setActiveProjectId = useCallback((id: string | null) => {
    setActiveProjectIdState(id);
    try {
      if (id) localStorage.setItem('aidevos_active_project', id);
      else localStorage.removeItem('aidevos_active_project');
    } catch {
      // ignore storage errors
    }
  }, []);

  // Batched SSE updates (100ms flush) to prevent UI jank under 50-100 concurrent runs
  const pendingLogsRef = useRef<LiveLogEntry[]>([]);
  const pendingStagesRef = useRef<Record<string, string>>({});
  const invalidateFlagsRef = useRef({ runs: false, specs: false, evidenceRunIds: new Set<string>() });

  useEffect(() => {
    if (!enabled) return;

    const flushInterval = setInterval(() => {
      if (pendingLogsRef.current.length > 0) {
        const batch = pendingLogsRef.current;
        pendingLogsRef.current = [];
        setLogsByRun((prev) => {
          const next = { ...prev };
          for (const entry of batch) {
            const existing = next[entry.runId] ?? [];
            const appended = [...existing, entry];
            next[entry.runId] =
              appended.length > MAX_LOGS_PER_RUN
                ? appended.slice(appended.length - MAX_LOGS_PER_RUN)
                : appended;
          }
          return next;
        });
      }

      if (Object.keys(pendingStagesRef.current).length > 0) {
        const stagePatch = pendingStagesRef.current;
        pendingStagesRef.current = {};
        setRunLiveStage((prev) => ({ ...prev, ...stagePatch }));
      }

      if (invalidateFlagsRef.current.runs) {
        invalidateFlagsRef.current.runs = false;
        void queryClient.invalidateQueries({ queryKey: ['runs'] });
      }
      if (invalidateFlagsRef.current.specs) {
        invalidateFlagsRef.current.specs = false;
        void queryClient.invalidateQueries({ queryKey: ['specs'] });
      }
      if (invalidateFlagsRef.current.evidenceRunIds.size > 0) {
        const ids = Array.from(invalidateFlagsRef.current.evidenceRunIds);
        invalidateFlagsRef.current.evidenceRunIds.clear();
        for (const runId of ids) {
          void queryClient.invalidateQueries({ queryKey: ['evidence', runId] });
        }
      }
    }, 100);

    const disconnect = connectSseStream('/api/v1/events', getAuthHeaders, {
      onOpen: () => setSseConnected(true),
      onError: () => setSseConnected(false),
      onUnauthorized: () => {
        setSseConnected(false);
        notifyUnauthorized();
      },
      onEvent: (eventName, _payload, raw) => {
        const record = parseSseEventEnvelope(raw);
        if (eventName === 'task_log' && typeof record.runId === 'string') {
          const entry: LiveLogEntry = {
            runId: record.runId,
            stage: typeof record.stage === 'string' ? record.stage : 'sandbox',
            timestamp: typeof record.timestamp === 'string' ? record.timestamp : new Date().toISOString(),
            chunk: typeof record.chunk === 'string' ? record.chunk : '',
          };
          pendingLogsRef.current.push(entry);
          pendingStagesRef.current[entry.runId] = entry.stage;
          return;
        }
        if (eventName === 'run_updated' || eventName === 'batch_dispatched' || eventName === 'run_created') {
          invalidateFlagsRef.current.runs = true;
          if (typeof record.runId === 'string') {
            invalidateFlagsRef.current.evidenceRunIds.add(record.runId);
          }
          return;
        }
        if (eventName === 'specs_synced') {
          invalidateFlagsRef.current.specs = true;
        }
      },
    });

    return () => {
      clearInterval(flushInterval);
      disconnect();
    };
  }, [enabled, getAuthHeaders, notifyUnauthorized, queryClient]);

  const getRunLogs = useCallback((runId: string): LiveLogEntry[] => logsByRun[runId] ?? [], [logsByRun]);

  const openSettings = useCallback((tab: SettingsNavigationTarget = 'general') => {
    setSettingsTab(tab);
    setSettingsOpen(false);
    navigate(resolveSettingsPath(tab));
  }, [navigate]);

  return (
    <WorkspaceContext.Provider
      value={{
        api,
        projects,
        projectsLoading: projectsQuery.isLoading,
        activeProjectId: resolvedProjectId,
        activeProject,
        setActiveProjectId,
        runs,
        runsLoading: runsQuery.isLoading,
        templates,
        sseConnected,
        runLiveStage,
        getRunLogs,
        settingsOpen,
        setSettingsOpen,
        settingsTab,
        openSettings,
        commandOpen,
        setCommandOpen,
        defaultBackend,
        setDefaultBackend,
        defaultModel,
        setDefaultModel,
      }}
    >
      {children}
    </WorkspaceContext.Provider>
  );
}

export function useWorkspace(): WorkspaceContextValue {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) throw new Error('useWorkspace must be used within WorkspaceProvider');
  return ctx;
}
