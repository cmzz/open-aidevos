import React, { useEffect, useMemo, useState } from 'react';
import {
  badgeClassForIntakePhase,
  extractDecomposedChangeKeys,
  extractInvestigationSummary,
  extractSpecRevisionGeneration,
  formatIntakePhaseLabel,
  formatIssueSourceBadge,
  formatRunKindBadge,
} from './issue-pipeline';
import {
  formatSandboxStageLabel,
  formatStepDurationMs,
  isRedundantMilestoneChunk,
  stripAnsiCodes,
} from './log-format';

type Screen = 'intake' | 'batch' | 'tower' | 'cockpit';
type IntakeTab = 'openspecs' | 'issue-pipeline';
type TowerFilter = 'all' | 'awaiting_review' | 'failed' | 'running' | 'published';
type IssueIntakeAction = 'triage' | 'author-spec';

interface Project {
  id: string;
  forgeKind: 'github' | 'ghe' | 'gitlab' | 'gitea';
  forgeInstance: string;
  forgeRepoId: string;
  defaultBranch: string;
  localRepoPath?: string;
}

interface SpecRevision {
  id: string;
  changeKey: string;
  revision: number;
  state: 'draft' | 'frozen' | 'archived';
  sourceSha: string;
  bundleSha: string;
  title: string;
  targetPaths: string[];
  lint: {
    ready: boolean;
    sizeClass: string;
    issues: Array<{ severity: string; code: string; message: string }>;
  };
}

interface WorkflowTemplate {
  id: string;
  slug: string;
  version: number;
  definition: { name: string; description?: string };
}

interface RunSummary {
  id: string;
  specChangeKey: string;
  runKind?: string;
  state: string;
  generation: number;
  sourceRef: string;
  baseSha: string;
  headSha: string | null;
  diffSha: string | null;
  createdAt: string;
}

interface IssueIntake {
  issueNumber: string;
  issueUrl: string | null;
  title: string;
  reservedChangeKey: string;
  profile: string;
  phase: string;
  sourceKind?: string;
  clarificationsLeft: number;
  autoImplRequested: boolean;
  metadata: Record<string, unknown>;
}

interface EvidenceRecord {
  id: string;
  kind: string;
  slot: string;
  headSha: string | null;
  diffSha: string | null;
  objectSha: string;
  envelope?: { alg: string; keyId: string; signature: string };
  payload?: Record<string, unknown>;
}

interface DiffLine {
  kind: 'context' | 'add' | 'del';
  content: string;
}

interface EvidenceResponse {
  run: RunSummary;
  tasks: Array<{ id: string; nodeKey: string; kind: string; state: string; failureCode: string | null }>;
  evidence: EvidenceRecord[];
  parsedDiff: Array<{
    oldPath: string;
    newPath: string;
    additions: number;
    deletions: number;
    hunks: Array<{ header: string; lines: Array<DiffLine | string> }>;
  }>;
  pullRequest: { externalId: string | null; url: string | null; state: string; headSha: string } | null;
  auditEvents: Array<{ id: number; eventType: string; actorSubject: string; createdAt: string }>;
}

interface LiveLogEntry {
  runId: string;
  stage: string;
  timestamp: string;
  chunk: string;
}

interface OverlapPreview {
  conflictCount: number;
  conflicts: Array<{ changeA: string; changeB: string; sharedPaths: string[] }>;
  waves: Array<{ waveIndex: number; changeKeys: string[] }>;
}

interface CompiledIssueDraft {
  changeKey: string;
  idempotencyKey: string;
  files: Record<string, string>;
  lint: {
    ready: boolean;
    sizeClass: string;
    issues: Array<{ severity: string; code: string; message: string }>;
  };
}

export function App(): React.ReactElement {
  const [screen, setScreen] = useState<Screen>('intake');
  const [intakeTab, setIntakeTab] = useState<IntakeTab>('openspecs');
  const [authToken, setAuthToken] = useState<string>(() => localStorage.getItem('aidevos_bearer') ?? '');
  const [authInfo, setAuthInfo] = useState<{ authMode: string; subject: string; roles: string[] } | null>(null);
  const [sseConnected, setSseConnected] = useState<boolean>(false);
  const [projects, setProjects] = useState<Project[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [specs, setSpecs] = useState<SpecRevision[]>([]);
  const [issueIntakes, setIssueIntakes] = useState<IssueIntake[]>([]);
  const [issueIntakeMessage, setIssueIntakeMessage] = useState<string | null>(null);
  const [manualIssueNumber, setManualIssueNumber] = useState<string>('');
  const [manualIssueAction, setManualIssueAction] = useState<IssueIntakeAction>('triage');
  const [pendingIssueAction, setPendingIssueAction] = useState<string | null>(null);
  const [templates, setTemplates] = useState<WorkflowTemplate[]>([]);
  const [selectedTemplate, setSelectedTemplate] = useState<string>('standard-feature');
  const [selectedBackend, setSelectedBackend] = useState<string>('');
  const [selectedModel, setSelectedModel] = useState<string>('');
  const [selectedSpecIds, setSelectedSpecIds] = useState<string[]>([]);
  const [overlapPreview, setOverlapPreview] = useState<OverlapPreview | null>(null);
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [towerFilter, setTowerFilter] = useState<TowerFilter>('all');
  const [towerSearch, setTowerSearch] = useState<string>('');
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [evidenceView, setEvidenceView] = useState<EvidenceResponse | null>(null);
  const [liveLogs, setLiveLogs] = useState<LiveLogEntry[]>([]);
  const [runLiveStage, setRunLiveStage] = useState<Record<string, string>>({});
  const [showArchived, setShowArchived] = useState(false);
  const [banner, setBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [showRegister, setShowRegister] = useState(false);
  const [showIssueCompiler, setShowIssueCompiler] = useState(false);
  const [issueDraftInput, setIssueDraftInput] = useState({
    issueNumber: '42',
    title: '',
    body: '',
    targetPaths: '',
    verificationCommands: 'pnpm typecheck, pnpm test',
  });
  const [compiledDraft, setCompiledDraft] = useState<CompiledIssueDraft | null>(null);
  const [showRebaseForm, setShowRebaseForm] = useState(false);
  const [rebaseBaseSha, setRebaseBaseSha] = useState('');
  const [newProj, setNewProj] = useState({
    forgeKind: 'github' as Project['forgeKind'],
    forgeInstance: 'github.com',
    forgeRepoId: '',
    defaultBranch: 'main',
    localRepoPath: '',
  });

  async function copyText(label: string, text: string): Promise<void> {
    if (!navigator.clipboard) {
      setBanner({ kind: 'err', text: 'Clipboard access is unavailable in this browser.' });
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      setBanner({ kind: 'ok', text: `${label} copied to clipboard.` });
    } catch {
      setBanner({ kind: 'err', text: `Could not copy ${label.toLowerCase()}.` });
    }
  }

  function apiHeaders(extra: Record<string, string> = {}): Record<string, string> {
    const h: Record<string, string> = { ...extra };
    if (authToken.trim()) h.authorization = `Bearer ${authToken.trim()}`;
    return h;
  }

  async function refreshAll(): Promise<void> {
    try {
      const [meRes, pRes, tRes, rRes] = await Promise.all([
        fetch('/api/v1/auth/me', { headers: apiHeaders() }),
        fetch('/api/v1/projects', { headers: apiHeaders() }),
        fetch('/api/v1/templates', { headers: apiHeaders() }),
        fetch('/api/v1/runs', { headers: apiHeaders() }),
      ]);
      if (meRes.ok) {
        const me = await meRes.json();
        setAuthInfo({
          authMode: me.authMode,
          subject: me.identity?.subject ?? 'unauthenticated',
          roles: me.identity?.roles ?? [],
        });
      }
      if (pRes.status === 401) {
        setBanner({ kind: 'err', text: 'Authentication required: provide an OIDC Bearer token in the header.' });
        return;
      }
      const pList: Project[] = pRes.ok ? (await pRes.json()).projects ?? [] : [];
      setProjects(pList);
      const chosenProjectId =
        activeProjectId && pList.some((p) => p.id === activeProjectId)
          ? activeProjectId
          : pList[0]?.id ?? null;
      if (chosenProjectId !== activeProjectId) setActiveProjectId(chosenProjectId);

      if (chosenProjectId) {
        const [sRes, iRes] = await Promise.all([
          fetch(`/api/v1/projects/${chosenProjectId}/specs`, { headers: apiHeaders() }),
          fetch(`/api/v1/projects/${chosenProjectId}/issue-intakes`, { headers: apiHeaders() }),
        ]);
        if (sRes.ok) setSpecs((await sRes.json()).specs ?? []);

        if (iRes.status === 404) {
          setIssueIntakes([]);
          setIssueIntakeMessage('Issue Pipeline is not available from this Control Plane.');
        } else if (iRes.ok) {
          const intakeData = (await iRes.json()) as
            | Partial<{ issueIntakes: IssueIntake[]; intakes: IssueIntake[] }>
            | IssueIntake[]
            | null;
          const intakeList = Array.isArray(intakeData)
            ? intakeData
            : intakeData?.issueIntakes ?? intakeData?.intakes ?? [];
          setIssueIntakes(intakeList);
          setIssueIntakeMessage(null);
        } else {
          setIssueIntakes([]);
          setIssueIntakeMessage(`Unable to load Issue Pipeline data (${iRes.status}).`);
        }
      } else {
        setSpecs([]);
        setIssueIntakes([]);
        setIssueIntakeMessage('Select a repository to inspect its issue pipeline.');
      }
      if (tRes.ok) setTemplates((await tRes.json()).templates ?? []);
      if (rRes.ok) {
        const rList: RunSummary[] = (await rRes.json()).runs ?? [];
        setRuns(rList);
        if (!activeRunId && rList[0]) setActiveRunId(rList[0].id);
      }
    } catch (err) {
      setBanner({ kind: 'err', text: `Control Plane unreachable: ${err instanceof Error ? err.message : String(err)}` });
    }
  }

  useEffect(() => {
    void refreshAll();
    const timer = setInterval(() => void refreshAll(), 3500);

    // Real-time SSE push when running without custom Bearer header (EventSource limitation)
    let es: EventSource | null = null;
    if (!authToken.trim() && typeof EventSource !== 'undefined') {
      es = new EventSource('/api/v1/events');
      es.addEventListener('connected', () => setSseConnected(true));
      es.addEventListener('run_updated', () => void refreshAll());
      es.addEventListener('run_created', () => void refreshAll());
      es.addEventListener('batch_dispatched', () => void refreshAll());
      es.addEventListener('task_log', (event) => {
        try {
          const parsed = JSON.parse((event as MessageEvent<string>).data);
          const entry = (parsed?.payload ?? parsed) as LiveLogEntry;
          if (entry.runId && entry.stage) {
            setRunLiveStage((current) => ({ ...current, [entry.runId]: entry.stage }));
          }
          if (entry.runId === activeRunId) {
            setLiveLogs((current) => {
              if (current.some((item) =>
                item.runId === entry.runId && item.stage === entry.stage &&
                item.timestamp === entry.timestamp && item.chunk === entry.chunk
              )) return current;
              return [...current, entry].slice(-200);
            });
          }
        } catch {
          // Ignore malformed events.
        }
      });
      es.onerror = () => setSseConnected(false);
    } else {
      setSseConnected(false);
    }

    return () => {
      clearInterval(timer);
      if (es) es.close();
    };
  }, [activeProjectId, activeRunId, authToken]);

  useEffect(() => {
    setEvidenceView(null);
    setLiveLogs([]);
    setShowRebaseForm(false);
  }, [activeRunId]);

  useEffect(() => {
    if (!activeRunId) return;
    let cancelled = false;
    void fetch(`/api/v1/runs/${activeRunId}/logs`, { headers: apiHeaders() })
      .then((response) => response.ok ? response.json() : null)
      .then((data) => {
        if (cancelled || !data) return;
        setLiveLogs((current) => {
          const entries: LiveLogEntry[] = [...data.entries, ...current];
          const seen = new Set<string>();
          return entries.filter((entry) => {
            const key = JSON.stringify(entry);
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
          }).sort((a, b) => a.timestamp.localeCompare(b.timestamp)).slice(-200);
        });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [activeRunId, runs, authToken]);

  useEffect(() => {
    if (!activeRunId) return;
    let cancelled = false;
    void fetch(`/api/v1/runs/${activeRunId}/evidence`, { headers: apiHeaders() })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled && data) setEvidenceView(data);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [activeRunId, runs, authToken]);

  // Live pre-dispatch overlap & Wave 1/2/3 preview (014/015)
  useEffect(() => {
    const selected = specs.filter((s) => selectedSpecIds.includes(s.id));
    if (selected.length === 0) {
      setOverlapPreview(null);
      return;
    }
    let cancelled = false;
    void fetch('/api/v1/batches/overlap-check', {
      method: 'POST',
      headers: apiHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({
        specs: selected.map((s) => ({
          changeKey: s.changeKey,
          title: s.title,
          proposalMarkdown: '',
          targetPaths: s.targetPaths,
          acceptanceCriteria: ['synced'],
          verificationCommands: ['synced'],
        })),
      }),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled && data) setOverlapPreview(data);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [selectedSpecIds, specs, authToken]);

  async function handleRegisterProject(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    const res = await fetch('/api/v1/projects', {
      method: 'POST',
      headers: apiHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({
        ...newProj,
        localRepoPath: newProj.localRepoPath.trim() || undefined,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setBanner({ kind: 'err', text: `Register project failed: ${data.message ?? data.error}` });
      return;
    }
    setActiveProjectId(data.id);
    setShowRegister(false);
    setBanner({ kind: 'ok', text: `Registered ${data.forgeKind}://${data.forgeInstance}/${data.forgeRepoId}` });
    await refreshAll();
  }

  async function handleSyncSpecs(): Promise<void> {
    if (!activeProjectId) return;
    setBanner({ kind: 'ok', text: 'Syncing repo-native openspec/changes/* from Git...' });
    const res = await fetch(`/api/v1/projects/${activeProjectId}/sync-specs`, {
      method: 'POST',
      headers: apiHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({}),
    });
    const data = await res.json();
    if (!res.ok) {
      setBanner({ kind: 'err', text: `Sync failed: ${data.message ?? data.error}` });
      return;
    }
    setBanner({
      kind: 'ok',
      text: `Synced @ ${String(data.sourceSha ?? '').slice(0, 10)}: ${data.created?.length ?? 0} new, ${data.unchanged?.length ?? 0} unchanged`,
    });
    await refreshAll();
  }

  async function handleBatchDispatch(): Promise<void> {
    if (!activeProjectId || selectedSpecIds.length === 0) return;
    const res = await fetch('/api/v1/batches', {
      method: 'POST',
      headers: apiHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({
        projectId: activeProjectId,
        specIds: selectedSpecIds,
        templateSlug: selectedTemplate,
        enforceWaveBarrier: true,
        agentBackend: selectedBackend || undefined,
        agentModel: selectedModel.trim() || undefined,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setBanner({ kind: 'err', text: `Dispatch failed: ${data.error ?? res.status}` });
      return;
    }
    setBanner({
      kind: 'ok',
      text: `Dispatched ${data.dispatchedCount} runs across ${data.waves?.length ?? 1} wave(s) (overlap conflicts: ${data.overlapConflicts?.length ?? 0})`,
    });
    setSelectedSpecIds([]);
    setScreen('tower');
    await refreshAll();
  }

  async function triggerIssueIntakeAction(issueNumber: string, action: IssueIntakeAction): Promise<void> {
    const normalizedIssueNumber = issueNumber.trim().replace(/^#/, '');
    if (!normalizedIssueNumber || !activeProjectId) return;

    const actionKey = `${activeProjectId}:${normalizedIssueNumber}:${action}`;
    setPendingIssueAction(actionKey);
    try {
      const res = await fetch(
        `/api/v1/projects/${activeProjectId}/issue-intakes/${encodeURIComponent(normalizedIssueNumber)}/${action}`,
        {
          method: 'POST',
          headers: apiHeaders({ 'content-type': 'application/json' }),
          body: JSON.stringify({}),
        },
      );
      const data = await res.json().catch(() => ({})) as Record<string, unknown>;
      if (!res.ok) {
        setBanner({
          kind: 'err',
          text: `${action === 'triage' ? 'Trigger Triage' : 'Author Spec'} failed (${res.status}): ${String(data.message ?? data.error ?? 'request rejected')}`,
        });
        return;
      }

      setBanner({
        kind: 'ok',
        text: `${action === 'triage' ? 'Triggered triage' : 'Started spec authoring'} for Issue #${normalizedIssueNumber}.`,
      });
      await refreshAll();
    } catch (err) {
      setBanner({
        kind: 'err',
        text: `Issue Pipeline action failed: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setPendingIssueAction(null);
    }
  }

  async function handleManualIssueTrigger(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    await triggerIssueIntakeAction(manualIssueNumber, manualIssueAction);
  }

  async function handleRunControl(runId: string, action: 'cancel' | 'retry' | 'reconcile-publish'): Promise<void> {
    const res = await fetch(`/api/v1/runs/${runId}/${action}`, {
      method: 'POST',
      headers: apiHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({}),
    });
    const data = await res.json();
    if (!res.ok) {
      setBanner({ kind: 'err', text: `${action} failed (${res.status}): ${data.error ?? data.message}` });
      return;
    }
    setBanner({ kind: 'ok', text: `Run ${runId.slice(0, 8)} ${action} succeeded.` });
    await refreshAll();
  }

  async function handleCompileIssue(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    const defaultTargetPaths = issueDraftInput.targetPaths
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const defaultVerificationCommands = issueDraftInput.verificationCommands
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const res = await fetch('/api/v1/specs/compile-issue', {
      method: 'POST',
      headers: apiHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({
        issueNumber: issueDraftInput.issueNumber.trim() || '1',
        title: issueDraftInput.title.trim(),
        body: issueDraftInput.body,
        defaultTargetPaths: defaultTargetPaths.length > 0 ? defaultTargetPaths : undefined,
        defaultVerificationCommands: defaultVerificationCommands.length > 0 ? defaultVerificationCommands : undefined,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setBanner({ kind: 'err', text: `Issue compile failed: ${data.message ?? data.error}` });
      return;
    }
    setCompiledDraft(data);
    setBanner({
      kind: 'ok',
      text: `Compiled Issue #${issueDraftInput.issueNumber} -> openspec/changes/${data.changeKey}/ (${data.lint.ready ? 'READY' : 'NEEDS DETAILS'})`,
    });
  }

  async function handleRebaseRun(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    if (!evidenceView) return;
    const res = await fetch(`/api/v1/runs/${evidenceView.run.id}/rebase`, {
      method: 'POST',
      headers: apiHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ newBaseSha: rebaseBaseSha.trim() }),
    });
    const data = await res.json();
    if (!res.ok) {
      setBanner({ kind: 'err', text: `Rebase failed (${res.status}): ${data.error ?? data.message}` });
      return;
    }
    setShowRebaseForm(false);
    setRebaseBaseSha('');
    setBanner({
      kind: 'ok',
      text: `Rebased run to generation g${data.run.generation} @ ${data.run.baseSha.slice(0, 12)} (prior PR marked stale)`,
    });
    await refreshAll();
  }

  async function handleDecision(approved: boolean): Promise<void> {
    if (!evidenceView || !evidenceView.run.headSha) return;
    const endpoint = approved ? 'approve' : 'reject';
    const res = await fetch(`/api/v1/runs/${evidenceView.run.id}/${endpoint}`, {
      method: 'POST',
      headers: apiHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({
        expectedGeneration: evidenceView.run.generation,
        expectedHeadSha: evidenceView.run.headSha,
        expectedDiffSha: evidenceView.run.diffSha ?? undefined,
        publishNow: approved,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setBanner({
        kind: 'err',
        text: `${approved ? 'Approve' : 'Reject'} failed (${res.status}): ${data.message ?? data.error}`,
      });
      return;
    }
    setBanner({
      kind: 'ok',
      text: approved
        ? data.pullRequest?.url
          ? `Approved & Published PR #${data.pullRequest.externalId}: ${data.pullRequest.url}`
          : `Approved g${evidenceView.run.generation} @ ${evidenceView.run.headSha.slice(0, 10)}`
        : `Rejected g${evidenceView.run.generation}`,
    });
    await refreshAll();
  }

  const awaitingCount = runs.filter((r) => r.state === 'awaiting_review').length;
  const failedCount = runs.filter((r) => r.state === 'failed' || r.state === 'cancelled').length;
  const runningCount = runs.filter((r) => r.state === 'queued' || r.state === 'running' || r.state === 'publishing').length;
  const publishedCount = runs.filter((r) => r.state === 'published').length;

  const filteredRuns = useMemo(() => {
    return [...runs]
      .filter((r) => {
        if (towerFilter === 'awaiting_review') return r.state === 'awaiting_review';
        if (towerFilter === 'failed') return r.state === 'failed' || r.state === 'cancelled';
        if (towerFilter === 'running') return r.state === 'queued' || r.state === 'running' || r.state === 'publishing';
        if (towerFilter === 'published') return r.state === 'published';
        return true;
      })
      .filter((r) => !towerSearch.trim() || r.specChangeKey.toLowerCase().includes(towerSearch.toLowerCase()))
      .sort((a, b) => {
        const weight = (s: string) =>
          s === 'awaiting_review' ? 0 : s === 'failed' ? 1 : s === 'running' || s === 'publishing' ? 2 : 3;
        return weight(a.state) - weight(b.state);
      });
  }, [runs, towerFilter, towerSearch]);

  const activeSpecs = specs.filter((spec) => spec.state !== 'archived');
  const archivedSpecs = specs.filter((spec) => spec.state === 'archived');
  const frozenSpecIdsByChangeKey = useMemo(
    () =>
      new Map(
        specs
          .filter((spec) => spec.state === 'frozen')
          .map((spec) => [spec.changeKey, `spec-${spec.changeKey}`]),
      ),
    [specs],
  );
  const investigationSummary = useMemo(
    () => evidenceView ? extractInvestigationSummary(evidenceView.evidence) : null,
    [evidenceView],
  );

  const badgeClassForState = (state: string): string => {
    if (state === 'published') return 'badge ok';
    if (state === 'awaiting_review' || state === 'publishing') return 'badge warn';
    if (state === 'failed' || state === 'cancelled') return 'badge err';
    return 'badge';
  };

  return (
    <div className="layout">
      <header className="header">
        <div>
          <h1 style={{ margin: 0, fontSize: 20 }}>aidevos-open</h1>
          <div style={{ color: 'var(--muted)', fontSize: 12 }}>
            Repo-Native OpenSpec → Isolated Sandboxes → Exact-SHA PRs/MRs
            {authInfo ? ` · ${authInfo.authMode.toUpperCase()} (${authInfo.subject})` : ''}
            {sseConnected ? ' · LIVE SSE' : ''}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <input
            className="input"
            type="password"
            autoComplete="off"
            data-1p-ignore="true"
            data-lpignore="true"
            placeholder="OIDC Bearer token (optional)"
            value={authToken}
            onChange={(e) => {
              setAuthToken(e.target.value);
              localStorage.setItem('aidevos_bearer', e.target.value);
            }}
            style={{ width: 200 }}
          />
          <nav className="nav">
            <button className={screen === 'intake' ? 'active' : ''} onClick={() => setScreen('intake')}>
              1. Spec Intake ({activeSpecs.length})
            </button>
            <button className={screen === 'batch' ? 'active' : ''} onClick={() => setScreen('batch')}>
              2. Batch Dispatch
            </button>
            <button className={screen === 'tower' ? 'active' : ''} onClick={() => setScreen('tower')}>
              3. Fleet Tower ({awaitingCount} review / {failedCount} err)
            </button>
            <button className={screen === 'cockpit' ? 'active' : ''} onClick={() => setScreen('cockpit')}>
              4. PR Evidence Cockpit
            </button>
          </nav>
        </div>
      </header>

      {banner && (
        <div
          className={`card ${banner.kind === 'err' ? 'banner-error' : 'banner-ok'}`}
          style={{ padding: '10px 14px', fontSize: 13, display: 'flex', justifyContent: 'space-between' }}
        >
          <span>{banner.text}</span>
          <button className="btn" style={{ padding: '2px 8px' }} onClick={() => setBanner(null)}>
            Dismiss
          </button>
        </div>
      )}

      {screen === 'intake' && (
        <section>
          <div className="card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
              <h2 style={{ margin: 0, fontSize: 16 }}>Repository</h2>
              <select
                className="input"
                value={activeProjectId ?? ''}
                onChange={(e) => setActiveProjectId(e.target.value)}
              >
                {projects.length === 0 && <option value="">No repositories registered</option>}
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.forgeKind}://{p.forgeInstance}/{p.forgeRepoId} ({p.defaultBranch})
                  </option>
                ))}
              </select>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                className="btn"
                onClick={() => {
                  setIntakeTab('openspecs');
                  setShowIssueCompiler((v) => !v);
                }}
              >
                + Compile Issue
              </button>
              <button className="btn" onClick={() => setShowRegister((v) => !v)}>
                + Register Repo
              </button>
              <button className="btn btn-primary" disabled={!activeProjectId} onClick={() => void handleSyncSpecs()}>
                Sync from Git Repo
              </button>
            </div>
          </div>

          {intakeTab === 'openspecs' && showIssueCompiler && (
            <form className="card" onSubmit={(e) => void handleCompileIssue(e)}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                <h3 style={{ margin: 0, fontSize: 14 }}>Issue → Repo-Native OpenSpec Compiler</h3>
                <span className="badge">Commit generated files to Git for SSOT sync</span>
              </div>
              <div className="grid" style={{ marginBottom: 10 }}>
                <input
                  className="input"
                  placeholder="Issue # (e.g. 42)"
                  value={issueDraftInput.issueNumber}
                  onChange={(e) => setIssueDraftInput({ ...issueDraftInput, issueNumber: e.target.value })}
                  required
                />
                <input
                  className="input"
                  placeholder="Issue title (e.g. Add rate limiter to webhook handler)"
                  value={issueDraftInput.title}
                  onChange={(e) => setIssueDraftInput({ ...issueDraftInput, title: e.target.value })}
                  required
                />
                <input
                  className="input"
                  placeholder="Target paths (comma-separated, e.g. src/webhook.ts, tests/webhook.test.ts)"
                  value={issueDraftInput.targetPaths}
                  onChange={(e) => setIssueDraftInput({ ...issueDraftInput, targetPaths: e.target.value })}
                />
                <input
                  className="input"
                  placeholder="Verification commands (comma-separated)"
                  value={issueDraftInput.verificationCommands}
                  onChange={(e) => setIssueDraftInput({ ...issueDraftInput, verificationCommands: e.target.value })}
                />
              </div>
              <textarea
                className="input"
                rows={4}
                style={{ width: '100%', fontFamily: 'inherit', marginBottom: 10 }}
                placeholder="Paste Issue description and acceptance checklist (- [ ] ...)"
                value={issueDraftInput.body}
                onChange={(e) => setIssueDraftInput({ ...issueDraftInput, body: e.target.value })}
                required
              />
              <button className="btn btn-primary" type="submit">
                Compile OpenSpec Draft
              </button>

              {compiledDraft && (
                <div style={{ marginTop: 14, paddingTop: 12, borderTop: '1px solid var(--border)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                    <strong>openspec/changes/{compiledDraft.changeKey}/</strong>
                    <span className={`badge ${compiledDraft.lint.ready ? 'ok' : 'warn'}`}>
                      {compiledDraft.lint.ready ? 'LINT READY' : 'DRAFT'} · {compiledDraft.lint.sizeClass}
                    </span>
                  </div>
                  {Object.entries(compiledDraft.files).map(([filePath, content]) => (
                    <details key={filePath} open={filePath.endsWith('proposal.md')} style={{ marginBottom: 8, fontSize: 12 }}>
                      <summary style={{ cursor: 'pointer', marginBottom: 4 }}>
                        <code>{filePath}</code>
                        <button className="btn" type="button" style={{ marginLeft: 8, padding: '3px 8px', fontSize: 11 }} onClick={(event) => { event.preventDefault(); void copyText(filePath, content); }}>
                          Copy
                        </button>
                      </summary>
                      <pre className="diff-box" style={{ padding: 10 }}>
                        {content}
                      </pre>
                    </details>
                  ))}
                </div>
              )}
            </form>
          )}

          {showRegister && (
            <form className="card" onSubmit={(e) => void handleRegisterProject(e)}>
              <h3 style={{ marginTop: 0, fontSize: 14 }}>Register Git Repository</h3>
              <div className="grid">
                <select
                  className="input"
                  value={newProj.forgeKind}
                  onChange={(e) => setNewProj({ ...newProj, forgeKind: e.target.value as Project['forgeKind'] })}
                >
                  <option value="gitea">Gitea</option>
                  <option value="github">GitHub</option>
                  <option value="ghe">GitHub Enterprise</option>
                  <option value="gitlab">GitLab</option>
                </select>
                <input
                  className="input"
                  placeholder="Forge instance (e.g. github.com)"
                  value={newProj.forgeInstance}
                  onChange={(e) => setNewProj({ ...newProj, forgeInstance: e.target.value })}
                  required
                />
                <input
                  className="input"
                  placeholder="owner/repo"
                  value={newProj.forgeRepoId}
                  onChange={(e) => setNewProj({ ...newProj, forgeRepoId: e.target.value })}
                  required
                />
                <input
                  className="input"
                  placeholder="Local mirror path (leave blank to auto-clone)"
                  value={newProj.localRepoPath}
                  onChange={(e) => setNewProj({ ...newProj, localRepoPath: e.target.value })}
                />
              </div>
              <div style={{ marginTop: 12 }}>
                <button className="btn btn-primary" type="submit">
                  Save Repository
                </button>
              </div>
            </form>
          )}

          <div className="subtab-switcher" role="tablist" aria-label="Spec Intake views">
            <button
              className={intakeTab === 'openspecs' ? 'active' : ''}
              role="tab"
              aria-selected={intakeTab === 'openspecs'}
              onClick={() => setIntakeTab('openspecs')}
            >
              OpenSpecs
            </button>
            <button
              className={intakeTab === 'issue-pipeline' ? 'active' : ''}
              role="tab"
              aria-selected={intakeTab === 'issue-pipeline'}
              onClick={() => setIntakeTab('issue-pipeline')}
            >
              Issue Pipeline ({issueIntakes.length})
            </button>
          </div>

          {intakeTab === 'openspecs' && archivedSpecs.length > 0 && (
            <button className="btn" type="button" aria-pressed={showArchived} onClick={() => setShowArchived((value) => !value)} style={{ marginBottom: 12 }}>
              {showArchived ? 'Hide Archived' : `Show Archived (${archivedSpecs.length})`}
            </button>
          )}
          {intakeTab === 'openspecs' && (
            <div className="grid">
              {(showArchived ? specs : activeSpecs).map((spec) => (
                <div className="card openspec-card" id={`spec-${spec.changeKey}`} key={spec.id}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8 }}>
                    <strong>{spec.changeKey}</strong>
                    <span className={`badge ${spec.state === 'frozen' ? 'ok' : 'warn'}`}>
                      {spec.state.toUpperCase()} · r{spec.revision} · {spec.lint.sizeClass}
                    </span>
                  </div>
                  <div style={{ fontSize: 13, marginBottom: 8 }}>{spec.title}</div>
                  <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                    source_sha: <code>{spec.sourceSha.slice(0, 12)}</code>
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 4 }}>
                    targets: {spec.targetPaths.join(', ') || 'none'}
                  </div>
                  {spec.lint.issues.length > 0 && (
                    <div style={{ marginTop: 8, paddingTop: 8, borderTop: '1px solid var(--border)', fontSize: 12, color: 'var(--warn)' }}>
                      <strong>Pre-Flight Lint Issues:</strong>
                      {spec.lint.issues.map((iss, idx) => (
                        <div key={idx}>• [{iss.code}] {iss.message}</div>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {intakeTab === 'issue-pipeline' && (
            <section className="issue-pipeline">
              <form className="issue-trigger-form" onSubmit={(event) => void handleManualIssueTrigger(event)}>
                <div>
                  <label htmlFor="manual-issue-number">Issue number</label>
                  <input
                    id="manual-issue-number"
                    className="input"
                    inputMode="numeric"
                    placeholder="#42"
                    value={manualIssueNumber}
                    onChange={(event) => setManualIssueNumber(event.target.value)}
                    required
                  />
                </div>
                <div>
                  <label htmlFor="manual-issue-action">Operator action</label>
                  <select
                    id="manual-issue-action"
                    className="input"
                    value={manualIssueAction}
                    onChange={(event) => setManualIssueAction(event.target.value as IssueIntakeAction)}
                  >
                    <option value="triage">Trigger Triage</option>
                    <option value="author-spec">Author Spec</option>
                  </select>
                </div>
                <button
                  className="btn btn-primary"
                  type="submit"
                  disabled={!activeProjectId || !manualIssueNumber.trim() || pendingIssueAction !== null}
                >
                  Run Action
                </button>
              </form>

              <div className="card issue-intake-list">
                {issueIntakeMessage ? (
                  <div className="pipeline-empty">{issueIntakeMessage}</div>
                ) : issueIntakes.length === 0 ? (
                  <div className="pipeline-empty">No issue intakes are currently active.</div>
                ) : (
                  issueIntakes.map((intake) => {
                    const issueActionPrefix = `${activeProjectId}:${intake.issueNumber}`;
                    const decomposedChangeKeys = extractDecomposedChangeKeys(intake.metadata);
                    const specRevisionGeneration = extractSpecRevisionGeneration(intake.metadata);
                    const sourceBadge = formatIssueSourceBadge(intake.sourceKind);
                    return (
                      <article
                        className="issue-intake-row"
                        key={`${intake.issueNumber}:${intake.reservedChangeKey}`}
                      >
                        <div className="issue-intake-summary">
                          <div className="issue-intake-heading">
                            <strong>#{intake.issueNumber}</strong>
                            <span>{intake.title}</span>
                          </div>
                          <div className="issue-intake-meta">
                            <code>{intake.reservedChangeKey}</code>
                            <span className={`badge issue-source ${sourceBadge.toLowerCase()}`}>
                              {sourceBadge}
                            </span>
                            <span className="badge intake-profile">{intake.profile.toUpperCase()}</span>
                            <span className={badgeClassForIntakePhase(intake.phase)}>
                              {formatIntakePhaseLabel(intake.phase)}
                            </span>
                            {intake.phase === 'awaiting_clarification' && (
                              <span className="badge clarification-left">
                                Clarifications left: {intake.clarificationsLeft}
                              </span>
                            )}
                            {specRevisionGeneration !== null && (
                              <span className="badge spec-revision">Spec PR g{specRevisionGeneration}</span>
                            )}
                            {intake.autoImplRequested && <span className="badge auto-impl">AUTO_IMPL</span>}
                            {intake.issueUrl && (
                              <a href={intake.issueUrl} target="_blank" rel="noreferrer">
                                Forge Issue
                              </a>
                            )}
                          </div>
                          {decomposedChangeKeys.length > 0 && (
                            <div className="issue-lineage" aria-label="Decomposed child OpenSpecs">
                              <span className="issue-lineage-label">1 -&gt; N</span>
                              <div className="issue-lineage-chips">
                                {decomposedChangeKeys.map((changeKey) => {
                                  const frozenSpecId = frozenSpecIdsByChangeKey.get(changeKey);
                                  if (!frozenSpecId) {
                                    return (
                                      <span
                                        className="issue-lineage-chip"
                                        key={changeKey}
                                        title={`No frozen OpenSpec matches ${changeKey}`}
                                      >
                                        {changeKey}
                                      </span>
                                    );
                                  }

                                  return (
                                    <button
                                      className="issue-lineage-chip linked"
                                      key={changeKey}
                                      type="button"
                                      title={`View frozen OpenSpec ${changeKey}`}
                                      onClick={() => {
                                        setIntakeTab('openspecs');
                                        setShowArchived(false);
                                        window.requestAnimationFrame(() => {
                                          document
                                            .getElementById(frozenSpecId)
                                            ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                                        });
                                      }}
                                    >
                                      {changeKey}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          )}
                        </div>
                        <div className="issue-intake-actions">
                          <button
                            className="btn"
                            disabled={!activeProjectId || pendingIssueAction !== null}
                            onClick={() => void triggerIssueIntakeAction(intake.issueNumber, 'triage')}
                          >
                            {pendingIssueAction === `${issueActionPrefix}:triage` ? 'Triggering...' : 'Trigger Triage'}
                          </button>
                          <button
                            className="btn btn-primary"
                            disabled={!activeProjectId || pendingIssueAction !== null}
                            onClick={() => void triggerIssueIntakeAction(intake.issueNumber, 'author-spec')}
                          >
                            {pendingIssueAction === `${issueActionPrefix}:author-spec` ? 'Authoring...' : 'Author Spec'}
                          </button>
                        </div>
                      </article>
                    );
                  })
                )}
              </div>
            </section>
          )}
        </section>
      )}

      {screen === 'batch' && (
        <section>
          <div className="card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14, flexWrap: 'wrap', gap: 10 }}>
              <h2 style={{ margin: 0, fontSize: 16 }}>Batch Wave Dispatch (Enforced Overlap Barrier)</h2>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <button
                  className="btn"
                  onClick={() =>
                    setSelectedSpecIds(specs.filter((s) => s.state === 'frozen').map((s) => s.id))
                  }
                >
                  Select All Frozen
                </button>
                <select
                  className="input"
                  value={selectedTemplate}
                  onChange={(e) => setSelectedTemplate(e.target.value)}
                >
                  {templates.map((t) => (
                    <option key={t.id} value={t.slug}>
                      {t.slug} (v{t.version}) — {t.definition.name}
                    </option>
                  ))}
                </select>
                <select
                  className="input"
                  aria-label="Agent Backend Override"
                  value={selectedBackend}
                  onChange={(e) => setSelectedBackend(e.target.value)}
                >
                  <option value="">Backend: Template Default</option>
                  <option value="codex">Backend: codex</option>
                  <option value="claude-code">Backend: claude-code</option>
                  <option value="opencode">Backend: opencode</option>
                  <option value="internal-cli">Backend: internal-cli</option>
                  <option value="demo">Backend: demo</option>
                </select>
                <input
                  className="input"
                  style={{ width: 210 }}
                  placeholder="Model (e.g. auto/gpt-6.1-sol, 1zheai/mimo-v2.6-pro)"
                  value={selectedModel}
                  onChange={(e) => setSelectedModel(e.target.value)}
                />
                <button
                  className="btn btn-primary"
                  disabled={selectedSpecIds.length === 0}
                  onClick={() => void handleBatchDispatch()}
                >
                  Dispatch Selected ({selectedSpecIds.length})
                </button>
              </div>
            </div>

            {overlapPreview && (
              <div className="card" style={{ background: '#080a0d', marginBottom: 14 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8 }}>
                  <strong>Pre-Dispatch Wave Execution Plan</strong>
                  <span className={`badge ${overlapPreview.conflictCount > 0 ? 'warn' : 'ok'}`}>
                    {overlapPreview.waves.length} wave(s) · {overlapPreview.conflictCount} path conflict(s)
                  </span>
                </div>
                {overlapPreview.waves.map((w) => (
                  <div key={w.waveIndex} style={{ fontSize: 12, marginBottom: 4 }}>
                    <span className="badge" style={{ marginRight: 8 }}>Wave {w.waveIndex}</span>
                    {w.changeKeys.join('  ·  ')}
                    {w.waveIndex > 1 && (
                      <span style={{ color: 'var(--warn)', marginLeft: 8 }}>(held behind Wave {w.waveIndex - 1} barrier)</span>
                    )}
                  </div>
                ))}
                {overlapPreview.conflicts.map((c, idx) => (
                  <div key={idx} style={{ fontSize: 12, color: 'var(--warn)', marginTop: 4 }}>
                    ⚠ Overlap: {c.changeA} ↔ {c.changeB} on <code>{c.sharedPaths.join(', ')}</code>
                  </div>
                ))}
              </div>
            )}

            {specs
              .filter((s) => s.state === 'frozen')
              .map((spec) => {
                const checked = selectedSpecIds.includes(spec.id);
                return (
                  <label
                    key={spec.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 10,
                      padding: '8px 0',
                      borderBottom: '1px solid var(--border)',
                      cursor: 'pointer',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() =>
                        setSelectedSpecIds((prev) =>
                          checked ? prev.filter((id) => id !== spec.id) : [...prev, spec.id],
                        )
                      }
                    />
                    <strong>{spec.changeKey}</strong>
                    <span style={{ color: 'var(--muted)', fontSize: 12 }}>
                      {spec.title} · [{spec.targetPaths.join(', ')}]
                    </span>
                  </label>
                );
              })}
          </div>
        </section>
      )}

      {screen === 'tower' && (
        <section>
          <div className="card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
            <div className="nav">
              <button className={towerFilter === 'all' ? 'active' : ''} onClick={() => setTowerFilter('all')}>
                All ({runs.length})
              </button>
              <button className={towerFilter === 'awaiting_review' ? 'active' : ''} onClick={() => setTowerFilter('awaiting_review')}>
                Awaiting Review ({awaitingCount})
              </button>
              <button className={towerFilter === 'failed' ? 'active' : ''} onClick={() => setTowerFilter('failed')}>
                Failed / Cancelled ({failedCount})
              </button>
              <button className={towerFilter === 'running' ? 'active' : ''} onClick={() => setTowerFilter('running')}>
                Running ({runningCount})
              </button>
              <button className={towerFilter === 'published' ? 'active' : ''} onClick={() => setTowerFilter('published')}>
                Published ({publishedCount})
              </button>
            </div>
            <input
              className="input"
              placeholder="Filter by change key..."
              value={towerSearch}
              onChange={(e) => setTowerSearch(e.target.value)}
            />
          </div>

          <div className="card">
            {filteredRuns.length === 0 ? (
              <div style={{ color: 'var(--muted)', fontSize: 13 }}>No matching delivery runs.</div>
            ) : (
              filteredRuns.map((run) => {
                const runKindBadge = formatRunKindBadge(run.runKind);
                return (
                  <div
                    key={run.id}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      padding: '10px 0',
                      borderBottom: '1px solid var(--border)',
                      gap: 12,
                      flexWrap: 'wrap',
                    }}
                  >
                    <div>
                      <strong>{run.specChangeKey}</strong>{' '}
                      <span className={`badge run-kind ${runKindBadge.toLowerCase()}`}>
                        {runKindBadge}
                      </span>{' '}
                      <span className="badge">g{run.generation}</span>
                      <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                        ref: <code>{run.sourceRef}</code> · head: <code>{run.headSha?.slice(0, 12) ?? 'pending'}</code>
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                      {run.state === 'running' && runLiveStage[run.id] && (
                        <span className="badge live-stage">
                          LIVE · {formatSandboxStageLabel(runLiveStage[run.id]!)}
                        </span>
                      )}
                      <span className={badgeClassForState(run.state)}>{run.state.toUpperCase()}</span>
                      {(run.state === 'failed' || run.state === 'cancelled') && (
                        <button className="btn" onClick={() => void handleRunControl(run.id, 'retry')}>
                          Retry (g+1)
                        </button>
                      )}
                      {(run.state === 'queued' || run.state === 'running' || run.state === 'awaiting_review') && (
                        <button className="btn btn-danger" onClick={() => void handleRunControl(run.id, 'cancel')}>
                          Cancel
                        </button>
                      )}
                      {run.state === 'publishing' && (
                        <button className="btn" onClick={() => void handleRunControl(run.id, 'reconcile-publish')}>
                          Reconcile Publish
                        </button>
                      )}
                      <button
                        className="btn btn-primary"
                        onClick={() => {
                          if (run.id !== activeRunId) {
                            setEvidenceView(null);
                            setLiveLogs([]);
                          }
                          setActiveRunId(run.id);
                          setScreen('cockpit');
                        }}
                      >
                        Inspect Evidence
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>
      )}

      {screen === 'cockpit' && (
        <section>
          {(liveLogs.length > 0 || runs.find((run) => run.id === activeRunId)?.state === 'running') && (
            <div className="card">
              <h3 style={{ fontSize: 14, margin: '0 0 8px' }}>Live Sandbox Progress</h3>
              <div style={{ maxHeight: 320, overflowY: 'auto' }}>
                {liveLogs.length === 0 && <div>Waiting for sandbox progress...</div>}
                {liveLogs.map((entry, index) => {
                  const stepDuration = formatStepDurationMs(
                    index > 0 ? liveLogs[index - 1]?.timestamp : undefined,
                    entry.timestamp,
                  );
                  const cleanedChunk = stripAnsiCodes(entry.chunk);

                  return (
                    <div className="milestone-row" key={`${entry.timestamp}-${index}`}>
                      <div className="milestone-meta">
                        <span className="badge milestone-stage">
                          {formatSandboxStageLabel(entry.stage)}
                        </span>
                        <time className="milestone-time" dateTime={entry.timestamp} title={entry.timestamp}>
                          {new Date(entry.timestamp).toLocaleTimeString()}
                        </time>
                        {stepDuration && <span className="badge step-duration">{stepDuration}</span>}
                      </div>
                      {!isRedundantMilestoneChunk(entry.stage, entry.chunk) && (
                        <pre className="milestone-log">{cleanedChunk}</pre>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
          {!evidenceView || evidenceView.run.id !== activeRunId ? (
            <div className="card">{activeRunId ? 'Loading SHA-bound evidence...' : 'Select a run from Fleet Tower to inspect SHA-bound evidence.'}</div>
          ) : (
            <div className="card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14, flexWrap: 'wrap', gap: 8 }}>
                <div>
                  <h2 style={{ margin: 0, fontSize: 16 }}>
                    Evidence Cockpit · {evidenceView.run.specChangeKey}
                  </h2>
                  <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 4 }}>
                    <span className="badge ok">GEN g{evidenceView.run.generation}</span>{' '}
                    <span className="badge">HEAD {evidenceView.run.headSha?.slice(0, 12) ?? '—'}</span>{' '}
                    {evidenceView.run.headSha && (
                      <button className="btn" type="button" style={{ padding: '3px 8px', fontSize: 11 }} onClick={() => void copyText('HEAD SHA', evidenceView.run.headSha!)}>
                        Copy
                      </button>
                    )}{' '}
                    <span className="badge">DIFF_SHA {evidenceView.run.diffSha?.slice(0, 16) ?? '—'}</span>
                    {evidenceView.evidence.find((e) => e.kind === 'attestation')?.envelope && (
                      <>
                        {' '}
                        <span className="badge ok">
                          ATTESTED ({evidenceView.evidence.find((e) => e.kind === 'attestation')?.envelope?.keyId})
                        </span>
                      </>
                    )}
                  </div>
                  {evidenceView.pullRequest?.url && (
                    <div style={{ marginTop: 6, fontSize: 13 }}>
                      PR/MR #{evidenceView.pullRequest.externalId}:{' '}
                      <a href={evidenceView.pullRequest.url} target="_blank" rel="noreferrer" style={{ color: '#93c5fd' }}>
                        {evidenceView.pullRequest.url}
                      </a>{' '}
                      <span className="badge ok">{evidenceView.pullRequest.state}</span>
                    </div>
                  )}
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    className="btn"
                    onClick={() => {
                      setRebaseBaseSha(evidenceView.run.baseSha);
                      setShowRebaseForm((v) => !v);
                    }}
                  >
                    Rebase (g+1)
                  </button>
                  <button
                    className="btn btn-danger"
                    disabled={evidenceView.run.state !== 'awaiting_review'}
                    onClick={() => void handleDecision(false)}
                  >
                    Reject
                  </button>
                  <button
                    className="btn btn-primary"
                    disabled={evidenceView.run.state !== 'awaiting_review'}
                    onClick={() => void handleDecision(true)}
                  >
                    Approve & Publish PR/MR
                  </button>
                </div>
              </div>

              {showRebaseForm && (
                <form
                  onSubmit={(e) => void handleRebaseRun(e)}
                  style={{
                    display: 'flex',
                    gap: 8,
                    alignItems: 'center',
                    marginBottom: 14,
                    padding: 12,
                    background: '#080a0d',
                    borderRadius: 6,
                    border: '1px solid var(--border)',
                    flexWrap: 'wrap',
                  }}
                >
                  <span style={{ fontSize: 12, color: 'var(--muted)' }}>Target base SHA (40/64 hex):</span>
                  <input
                    className="input"
                    style={{ flex: 1, minWidth: 280, fontFamily: 'ui-monospace, monospace' }}
                    value={rebaseBaseSha}
                    onChange={(e) => setRebaseBaseSha(e.target.value)}
                    placeholder="40-char commit SHA"
                    required
                  />
                  <button className="btn btn-primary" type="submit">
                    Trigger g{evidenceView.run.generation + 1} Rebase
                  </button>
                </form>
              )}

              {investigationSummary && (
                <details className="investigation-report">
                  <summary>Investigation Report</summary>
                  <div className="investigation-report-body">
                    <div className="investigation-facts">
                      <div>
                        <span>Classification</span>
                        <strong>{investigationSummary.classification}</strong>
                      </div>
                      <div>
                        <span>Confidence</span>
                        <strong className={`badge confidence-${investigationSummary.confidence.toLowerCase()}`}>
                          {investigationSummary.confidence}
                        </strong>
                      </div>
                    </div>
                    <div>
                      <h4>Grounded Citations</h4>
                      {investigationSummary.citations.length > 0 ? (
                        <ul>
                          {investigationSummary.citations.map((citation) => (
                            <li key={citation}><code>{citation}</code></li>
                          ))}
                        </ul>
                      ) : (
                        <div className="investigation-empty">None recorded.</div>
                      )}
                    </div>
                    <div>
                      <h4>Clarifying Questions</h4>
                      {investigationSummary.questions.length > 0 ? (
                        <ol>
                          {investigationSummary.questions.map((question) => (
                            <li key={question}>{question}</li>
                          ))}
                        </ol>
                      ) : (
                        <div className="investigation-empty">None.</div>
                      )}
                    </div>
                  </div>
                </details>
              )}

              {/* Verification Gates & Offline Logs */}
              <div style={{ marginBottom: 16 }}>
                <h3 style={{ fontSize: 14, margin: '8px 0' }}>Deterministic Verification Gates</h3>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
                  {evidenceView.tasks.map((t) => (
                    <span key={t.id} className={badgeClassForState(t.state === 'succeeded' ? 'published' : t.state)}>
                      {t.nodeKey} ({t.kind}): {t.state}
                      {t.failureCode ? ` [${t.failureCode}]` : ''}
                    </span>
                  ))}
                </div>
                {evidenceView.evidence
                  .filter((e) => e.kind === 'verification' && !e.slot.startsWith('review-'))
                  .map((v) => (
                    <details key={v.id} style={{ marginBottom: 8, fontSize: 12 }}>
                      <summary style={{ cursor: 'pointer' }}>
                        Gate <code>{v.slot}</code> · exit={String(v.payload?.exitCode ?? '?')} · sha={(v.objectSha ?? '').slice(0, 12)}
                      </summary>
                      <pre className="diff-box" style={{ padding: 10 }}>
                        {stripAnsiCodes(String(v.payload?.logs ?? 'No stdout captured'))}
                      </pre>
                    </details>
                  ))}
              </div>

              {/* Cross-Model Adversarial Review Findings */}
              {evidenceView.evidence.some((e) => e.slot.startsWith('review-')) && (
                <div style={{ marginBottom: 16 }}>
                  <h3 style={{ fontSize: 14, margin: '8px 0' }}>Cross-Model Adversarial Review</h3>
                  {evidenceView.evidence
                    .filter((e) => e.slot.startsWith('review-'))
                    .map((rev) => (
                      <details key={rev.id} open style={{ marginBottom: 8, fontSize: 12 }}>
                        <summary style={{ cursor: 'pointer' }}>
                          Review <code>{rev.slot}</code> ·{' '}
                          <span className={`badge ${rev.payload?.approved === false ? 'err' : 'ok'}`}>
                            {rev.payload?.approved === false ? 'BLOCKED' : 'APPROVED'}
                          </span>
                        </summary>
                        <pre className="diff-box" style={{ padding: 10 }}>
                          {stripAnsiCodes(JSON.stringify(rev.payload ?? {}, null, 2))}
                        </pre>
                      </details>
                    ))}
                </div>
              )}

              {/* Line-Colored Unified Diff */}
              <h3 style={{ fontSize: 14, margin: '8px 0' }}>Canonical Unified Diff</h3>
              {evidenceView.parsedDiff.length === 0 ? (
                <div style={{ color: 'var(--muted)', fontSize: 13 }}>No candidate diff uploaded yet.</div>
              ) : (
                evidenceView.parsedDiff.map((file) => (
                  <div key={file.newPath} style={{ marginBottom: 12 }}>
                    <div style={{ fontSize: 13, marginBottom: 4 }}>
                      <strong>{file.newPath}</strong>{' '}
                      <span className="badge ok">+{file.additions}</span>{' '}
                      <span className="badge err">-{file.deletions}</span>
                    </div>
                    <div className="diff-box">
                      {file.hunks.map((h, i) => (
                        <div key={i}>
                          <div className="diff-line diff-hunk">{h.header}</div>
                          {h.lines.map((line, j) => {
                            const kind =
                              typeof line === 'string'
                                ? line.startsWith('+')
                                  ? 'add'
                                  : line.startsWith('-')
                                    ? 'del'
                                    : 'context'
                                : line.kind;
                            const text =
                              typeof line === 'string'
                                ? line
                                : `${kind === 'add' ? '+' : kind === 'del' ? '-' : ' '}${line.content}`;
                            const cls =
                              kind === 'add'
                                ? 'diff-line diff-add'
                                : kind === 'del'
                                  ? 'diff-line diff-del'
                                  : 'diff-line';
                            return (
                              <div key={j} className={cls}>
                                {text}
                              </div>
                            );
                          })}
                        </div>
                      ))}
                    </div>
                  </div>
                ))
              )}

              {/* Immutable Audit Trail */}
              <div style={{ marginTop: 18, paddingTop: 14, borderTop: '1px solid var(--border)' }}>
                <h3 style={{ fontSize: 14, margin: '0 0 8px 0' }}>
                  Immutable Audit Trail ({evidenceView.auditEvents.length})
                </h3>
                {evidenceView.auditEvents.length === 0 ? (
                  <div style={{ color: 'var(--muted)', fontSize: 12 }}>No audit events recorded yet.</div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {evidenceView.auditEvents.map((ev) => (
                      <div
                        key={ev.id}
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          fontSize: 12,
                          padding: '6px 10px',
                          background: '#080a0d',
                          borderRadius: 6,
                          border: '1px solid var(--border)',
                        }}
                      >
                        <div>
                          <code>{ev.eventType}</code>{' '}
                          <span style={{ color: 'var(--muted)' }}>by {ev.actorSubject}</span>
                        </div>
                        <span style={{ color: 'var(--muted)' }}>{ev.createdAt}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
