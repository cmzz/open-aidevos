import { useEffect, useState } from 'react';

type Screen = 'intake' | 'dispatch' | 'fleet' | 'cockpit';

interface ProjectItem {
  id: string;
  forgeKind: string;
  forgeInstance: string;
  forgeRepoId: string;
  defaultBranch: string;
  localRepoPath?: string;
}

interface SpecItem {
  id: string;
  changeKey: string;
  revision: number;
  state: 'draft' | 'frozen' | 'archived';
  sourceSha: string;
  bundleSha: string;
  title: string;
  targetPaths: string[];
  lint: { ready: boolean; sizeClass: string; issues: Array<{ severity: string; message: string }> };
}

interface TemplateItem {
  id: string;
  slug: string;
  version: number;
  definition: { name: string; description?: string };
}

interface RunItem {
  id: string;
  projectId: string;
  specChangeKey: string;
  generation: number;
  state: string;
  sourceRef: string;
  targetRef: string;
  headSha: string | null;
  diffSha: string | null;
  createdAt: string;
}

interface EvidenceView {
  run: RunItem;
  parsedDiff: Array<{
    oldPath: string;
    newPath: string;
    additions: number;
    deletions: number;
    hunks: Array<{ header: string; lines: Array<{ kind: 'context' | 'add' | 'del'; content: string }> }>;
  }>;
  evidence: Array<{ id: string; kind: string; slot: string; headSha: string | null }>;
  pullRequest: { externalId: string | null; url: string | null; state: string } | null;
}

export function App() {
  const [screen, setScreen] = useState<Screen>('intake');
  const [projects, setProjects] = useState<ProjectItem[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string>('');
  const [specs, setSpecs] = useState<SpecItem[]>([]);
  const [selectedSpecIds, setSelectedSpecIds] = useState<string[]>([]);
  const [templates, setTemplates] = useState<TemplateItem[]>([]);
  const [selectedTemplateSlug, setSelectedTemplateSlug] = useState<string>('standard-feature');
  const [runs, setRuns] = useState<RunItem[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string>('');
  const [evidenceView, setEvidenceView] = useState<EvidenceView | null>(null);
  const [statusMessage, setStatusMessage] = useState<string>('');

  async function refreshAll() {
    try {
      const [projRes, tplRes, runRes] = await Promise.all([
        fetch('/api/v1/projects').then((r) => r.json()),
        fetch('/api/v1/templates').then((r) => r.json()),
        fetch('/api/v1/runs').then((r) => r.json()),
      ]);
      const pList: ProjectItem[] = projRes.projects ?? [];
      setProjects(pList);
      setTemplates(tplRes.templates ?? []);
      setRuns(runRes.runs ?? []);

      const pid = activeProjectId || pList[0]?.id || '';
      if (pid) {
        if (!activeProjectId) setActiveProjectId(pid);
        const specRes = await fetch(`/api/v1/projects/${pid}/specs`).then((r) => r.json());
        setSpecs(specRes.specs ?? []);
      }
    } catch {
      // Static preview fallback when control-plane is offline
    }
  }

  useEffect(() => {
    void refreshAll();
    const timer = setInterval(() => void refreshAll(), 3000);
    return () => clearInterval(timer);
  }, [activeProjectId]);

  useEffect(() => {
    if (!selectedRunId) return;
    fetch(`/api/v1/runs/${selectedRunId}/evidence`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data) setEvidenceView(data);
      })
      .catch(() => undefined);
  }, [selectedRunId, runs]);

  async function handleSyncSpecs() {
    if (!activeProjectId) return;
    setStatusMessage('Syncing repo-native OpenSpecs...');
    const res = await fetch(`/api/v1/projects/${activeProjectId}/sync-specs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    const data = await res.json();
    if (res.ok) {
      setStatusMessage(
        `Synced @ ${(data.sourceSha ?? '').slice(0, 10)}: ${data.created?.length ?? 0} new, ${data.unchanged?.length ?? 0} unchanged`,
      );
      await refreshAll();
    } else {
      setStatusMessage(`Sync failed: ${data.message ?? data.error}`);
    }
  }

  async function handleDispatchBatch() {
    if (!activeProjectId || selectedSpecIds.length === 0) return;
    const res = await fetch('/api/v1/batches', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        projectId: activeProjectId,
        specIds: selectedSpecIds,
        templateSlug: selectedTemplateSlug,
      }),
    });
    const data = await res.json();
    if (res.ok) {
      setStatusMessage(
        `Dispatched ${data.dispatchedCount} run(s); overlap warnings: ${data.overlapConflicts?.length ?? 0}`,
      );
      setSelectedSpecIds([]);
      setScreen('fleet');
      await refreshAll();
    }
  }

  async function handleDecision(approved: boolean) {
    if (!evidenceView?.run.headSha) return;
    const endpoint = approved ? 'approve' : 'reject';
    const res = await fetch(`/api/v1/runs/${evidenceView.run.id}/${endpoint}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        expectedGeneration: evidenceView.run.generation,
        expectedHeadSha: evidenceView.run.headSha,
        expectedDiffSha: evidenceView.run.diffSha,
        publishNow: approved,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok) {
      setStatusMessage(
        approved
          ? data.pullRequest?.url
            ? `Published verified PR/MR: ${data.pullRequest.url}`
            : 'Approved with exact SHA binding.'
          : 'Rejected run.',
      );
      await refreshAll();
    }
  }

  const awaitingRuns = runs.filter((r) => r.state === 'awaiting_review');
  const otherRuns = runs.filter((r) => r.state !== 'awaiting_review');

  return (
    <div className="layout">
      <header className="header">
        <div>
          <h1 style={{ margin: 0, fontSize: 20 }}>aidevos-open</h1>
          <div style={{ color: 'var(--muted)', fontSize: 13 }}>
            Enterprise AI-Native Delivery Engine · Repo-Native OpenSpecs → Verified, SHA-Bound PRs/MRs
          </div>
        </div>
        <nav className="nav">
          <button className={screen === 'intake' ? 'active' : ''} onClick={() => setScreen('intake')}>
            1. Spec Intake ({specs.length})
          </button>
          <button
            className={screen === 'dispatch' ? 'active' : ''}
            onClick={() => setScreen('dispatch')}
          >
            2. Batch Dispatch
          </button>
          <button className={screen === 'fleet' ? 'active' : ''} onClick={() => setScreen('fleet')}>
            3. Fleet Tower ({runs.length})
          </button>
          <button
            className={screen === 'cockpit' ? 'active' : ''}
            onClick={() => setScreen('cockpit')}
          >
            4. PR Evidence Cockpit
          </button>
        </nav>
      </header>

      {statusMessage && (
        <div className="card" style={{ padding: '10px 14px', fontSize: 13, color: 'var(--ok)' }}>
          {statusMessage}
        </div>
      )}

      {screen === 'intake' && (
        <section className="card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
            <h2 style={{ margin: 0 }}>Repo-Native OpenSpec Intake</h2>
            <button
              onClick={() => void handleSyncSpecs()}
              disabled={!activeProjectId}
              style={{ padding: '8px 14px', borderRadius: 6, cursor: 'pointer' }}
            >
              Sync from Git Repo
            </button>
          </div>
          {projects.length === 0 ? (
            <p style={{ color: 'var(--muted)', fontSize: 14 }}>
              No repositories registered yet. Register a GitHub, GHE, GitLab, or Gitea repo via{' '}
              <code>POST /api/v1/projects</code> or run <code>docker compose up</code>.
            </p>
          ) : (
            <div className="grid">
              {specs.map((spec) => (
                <div key={spec.id} className="card" style={{ marginBottom: 0 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8 }}>
                    <strong>{spec.changeKey}</strong>
                    <span className={`badge ${spec.state === 'frozen' ? 'ok' : 'warn'}`}>
                      {spec.state.toUpperCase()} · rev {spec.revision} · {spec.lint.sizeClass}
                    </span>
                  </div>
                  <div style={{ fontSize: 13, marginBottom: 6 }}>{spec.title}</div>
                  <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                    source_sha: <code>{spec.sourceSha.slice(0, 12)}</code>
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 4 }}>
                    Paths: {spec.targetPaths.join(', ') || 'unscoped'}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {screen === 'dispatch' && (
        <section className="card">
          <h2 style={{ marginTop: 0 }}>Batch Dispatch &amp; SOP Templates</h2>
          <div style={{ marginBottom: 14 }}>
            <label style={{ fontSize: 13, marginRight: 8 }}>SOP Template:</label>
            <select
              value={selectedTemplateSlug}
              onChange={(e) => setSelectedTemplateSlug(e.target.value)}
              style={{ padding: '6px 10px' }}
            >
              {templates.map((t) => (
                <option key={t.id} value={t.slug}>
                  {t.slug} — {t.definition.name}
                </option>
              ))}
            </select>
          </div>
          <div className="grid">
            {specs
              .filter((s) => s.state === 'frozen')
              .map((spec) => {
                const checked = selectedSpecIds.includes(spec.id);
                return (
                  <label key={spec.id} className="card" style={{ marginBottom: 0, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) =>
                        setSelectedSpecIds((prev) =>
                          e.target.checked ? [...prev, spec.id] : prev.filter((id) => id !== spec.id),
                        )
                      }
                      style={{ marginRight: 8 }}
                    />
                    <strong>{spec.changeKey}</strong>
                    <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 6 }}>{spec.title}</div>
                  </label>
                );
              })}
          </div>
          <div style={{ marginTop: 16 }}>
            <button
              onClick={() => void handleDispatchBatch()}
              disabled={selectedSpecIds.length === 0}
              style={{ padding: '10px 16px', borderRadius: 6, cursor: 'pointer', fontWeight: 600 }}
            >
              Dispatch Selected ({selectedSpecIds.length})
            </button>
          </div>
        </section>
      )}

      {screen === 'fleet' && (
        <section className="card">
          <h2 style={{ marginTop: 0 }}>Fleet Run Control Tower (Exception-First)</h2>
          {[...awaitingRuns, ...otherRuns].map((run) => (
            <div
              key={run.id}
              className="card"
              onClick={() => {
                setSelectedRunId(run.id);
                setScreen('cockpit');
              }}
              style={{ cursor: 'pointer', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
            >
              <div>
                <span className={`badge ${run.state === 'awaiting_review' ? 'warn' : 'ok'}`}>
                  {run.state.toUpperCase()}
                </span>{' '}
                <strong>{run.specChangeKey}</strong> · g{run.generation}
              </div>
              <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                {run.headSha ? <code>{run.headSha.slice(0, 12)}</code> : 'pending candidate'}
              </div>
            </div>
          ))}
        </section>
      )}

      {screen === 'cockpit' && (
        <section className="card">
          <h2 style={{ marginTop: 0 }}>High-Trust PR Evidence Cockpit</h2>
          {!evidenceView ? (
            <p style={{ color: 'var(--muted)', fontSize: 14 }}>
              Select a run from the Fleet Tower to inspect its SHA-bound diff and verification proof.
            </p>
          ) : (
            <>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 14 }}>
                <span className="badge ok">GEN g{evidenceView.run.generation}</span>
                {evidenceView.run.headSha && (
                  <span className="badge ok">HEAD {evidenceView.run.headSha.slice(0, 12)}</span>
                )}
                {evidenceView.run.diffSha && (
                  <span className="badge">DIFF_SHA {evidenceView.run.diffSha.slice(0, 12)}</span>
                )}
              </div>
              {evidenceView.parsedDiff.map((file) => (
                <div key={file.newPath} style={{ marginBottom: 12 }}>
                  <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 4 }}>
                    {file.newPath} (+{file.additions} / -{file.deletions})
                  </div>
                  <pre className="diff">
                    {file.hunks
                      .map((h) =>
                        [
                          h.header,
                          ...h.lines.map(
                            (l) => `${l.kind === 'add' ? '+' : l.kind === 'del' ? '-' : ' '}${l.content}`,
                          ),
                        ].join('\n'),
                      )
                      .join('\n')}
                  </pre>
                </div>
              ))}
              {evidenceView.run.state === 'awaiting_review' && (
                <div style={{ display: 'flex', gap: 10, marginTop: 14 }}>
                  <button
                    onClick={() => void handleDecision(true)}
                    style={{ padding: '10px 16px', borderRadius: 6, cursor: 'pointer', fontWeight: 600 }}
                  >
                    Approve &amp; Publish PR/MR
                  </button>
                  <button
                    onClick={() => void handleDecision(false)}
                    style={{ padding: '10px 16px', borderRadius: 6, cursor: 'pointer' }}
                  >
                    Reject
                  </button>
                </div>
              )}
            </>
          )}
        </section>
      )}
    </div>
  );
}
