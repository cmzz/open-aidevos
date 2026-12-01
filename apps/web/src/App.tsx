import React, { useEffect, useMemo, useState } from 'react';

type Screen = 'intake' | 'batch' | 'tower' | 'cockpit';
type TowerFilter = 'all' | 'awaiting_review' | 'failed' | 'running' | 'published';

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
  state: string;
  generation: number;
  sourceRef: string;
  baseSha: string;
  headSha: string | null;
  diffSha: string | null;
  createdAt: string;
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

interface OverlapPreview {
  conflictCount: number;
  conflicts: Array<{ changeA: string; changeB: string; sharedPaths: string[] }>;
  waves: Array<{ waveIndex: number; changeKeys: string[] }>;
}

export function App(): React.ReactElement {
  const [screen, setScreen] = useState<Screen>('intake');
  const [authToken, setAuthToken] = useState<string>(() => localStorage.getItem('aidevos_bearer') ?? '');
  const [authInfo, setAuthInfo] = useState<{ authMode: string; subject: string; roles: string[] } | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [specs, setSpecs] = useState<SpecRevision[]>([]);
  const [templates, setTemplates] = useState<WorkflowTemplate[]>([]);
  const [selectedTemplate, setSelectedTemplate] = useState<string>('standard-feature');
  const [selectedSpecIds, setSelectedSpecIds] = useState<string[]>([]);
  const [overlapPreview, setOverlapPreview] = useState<OverlapPreview | null>(null);
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [towerFilter, setTowerFilter] = useState<TowerFilter>('all');
  const [towerSearch, setTowerSearch] = useState<string>('');
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [evidenceView, setEvidenceView] = useState<EvidenceResponse | null>(null);
  const [banner, setBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [showRegister, setShowRegister] = useState(false);
  const [newProj, setNewProj] = useState({
    forgeKind: 'github' as Project['forgeKind'],
    forgeInstance: 'github.com',
    forgeRepoId: '',
    defaultBranch: 'main',
    localRepoPath: '',
  });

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
        const sRes = await fetch(`/api/v1/projects/${chosenProjectId}/specs`, { headers: apiHeaders() });
        if (sRes.ok) setSpecs((await sRes.json()).specs ?? []);
      } else {
        setSpecs([]);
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
    return () => clearInterval(timer);
  }, [activeProjectId, authToken]);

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
              1. Spec Intake ({specs.length})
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
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="btn" onClick={() => setShowRegister((v) => !v)}>
                + Register Repo
              </button>
              <button className="btn btn-primary" disabled={!activeProjectId} onClick={() => void handleSyncSpecs()}>
                Sync from Git Repo
              </button>
            </div>
          </div>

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

          <div className="grid">
            {specs.map((spec) => (
              <div className="card" key={spec.id}>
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
        </section>
      )}

      {screen === 'batch' && (
        <section>
          <div className="card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14, flexWrap: 'wrap', gap: 10 }}>
              <h2 style={{ margin: 0, fontSize: 16 }}>Batch Wave Dispatch (Enforced Overlap Barrier)</h2>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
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
              filteredRuns.map((run) => (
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
                    <span className="badge">g{run.generation}</span>
                    <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                      ref: <code>{run.sourceRef}</code> · head: <code>{run.headSha?.slice(0, 12) ?? 'pending'}</code>
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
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
                        setActiveRunId(run.id);
                        setScreen('cockpit');
                      }}
                    >
                      Inspect Evidence
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </section>
      )}

      {screen === 'cockpit' && (
        <section>
          {!evidenceView ? (
            <div className="card">Select a run from Fleet Tower to inspect SHA-bound evidence.</div>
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
                <div style={{ display: 'flex', gap: 8 }}>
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
                  .filter((e) => e.kind === 'verification')
                  .map((v) => (
                    <details key={v.id} style={{ marginBottom: 8, fontSize: 12 }}>
                      <summary style={{ cursor: 'pointer' }}>
                        Gate <code>{v.slot}</code> · exit={String(v.payload?.exitCode ?? '?')} · sha={(v.objectSha ?? '').slice(0, 12)}
                      </summary>
                      <pre className="diff-box" style={{ padding: 10 }}>
                        {String(v.payload?.logs ?? 'No stdout captured')}
                      </pre>
                    </details>
                  ))}
              </div>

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
            </div>
          )}
        </section>
      )}
    </div>
  );
}
