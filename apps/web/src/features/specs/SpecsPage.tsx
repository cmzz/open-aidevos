import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Copy,
  FileCode2,
  GitCommitHorizontal,
  Layers,
  Play,
  RefreshCw,
  Search,
  Sparkles,
} from 'lucide-react';
import { ShaPill } from '../../components/domain/ShaPill';
import { WaveBarrierVisualizer } from '../../components/domain/WaveBarrierVisualizer';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Drawer } from '../../components/ui/Drawer';
import { EmptyState } from '../../components/ui/EmptyState';
import { Input, Select, Textarea } from '../../components/ui/Input';
import { useToast } from '../../components/ui/Toast';
import { cn } from '../../lib/cn';
import type { CompiledIssueDraft, OverlapPreview, SpecRevision } from '../../lib/types';
import { useWorkspace } from '../../lib/workspace';
import { buildBatchDispatchPayload, supportsReviewerModelOverride } from './dispatch-payload';

export function SpecsPage(): React.ReactElement {
  const {
    api,
    activeProject,
    activeProjectId,
    templates,
    openSettings,
    defaultBackend,
    defaultModel,
  } = useWorkspace();
  const { pushToast } = useToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [statusFilter, setStatusFilter] = useState<'active' | 'archived' | 'all'>('active');
  const [search, setSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [inspectSpec, setInspectSpec] = useState<SpecRevision | null>(null);
  const [syncing, setSyncing] = useState(false);

  // Batch Dispatch Controls
  const [selectedTemplate, setSelectedTemplate] = useState('standard-feature');
  const [backendOverride, setBackendOverride] = useState(defaultBackend);
  const [modelOverride, setModelOverride] = useState(defaultModel);
  const [reviewerModelOverride, setReviewerModelOverride] = useState('');
  const [waveDrawerOpen, setWaveDrawerOpen] = useState(false);
  const [overlapPreview, setOverlapPreview] = useState<OverlapPreview | null>(null);
  const [dispatching, setDispatching] = useState(false);

  // Issue -> OpenSpec Draft Compiler Drawer
  const [compilerOpen, setCompilerOpen] = useState(false);
  const [draftInput, setDraftInput] = useState({
    issueNumber: '42',
    title: '',
    body: '',
    targetPaths: '',
    verificationCommands: 'pnpm typecheck, pnpm test',
  });
  const [compiledDraft, setCompiledDraft] = useState<CompiledIssueDraft | null>(null);
  const [compiling, setCompiling] = useState(false);

  const specsQuery = useQuery({
    queryKey: ['specs', activeProjectId],
    queryFn: () => api.listSpecs(activeProjectId!),
    enabled: Boolean(activeProjectId),
  });

  const specs = specsQuery.data ?? [];
  const activeSpecs = useMemo(() => specs.filter((s) => s.state !== 'archived'), [specs]);
  const archivedSpecs = useMemo(() => specs.filter((s) => s.state === 'archived'), [specs]);
  const frozenSpecs = useMemo(() => specs.filter((s) => s.state === 'frozen'), [specs]);

  const visibleSpecs = useMemo(() => {
    const base =
      statusFilter === 'active' ? activeSpecs : statusFilter === 'archived' ? archivedSpecs : specs;
    const q = search.trim().toLowerCase();
    if (!q) return base;
    return base.filter(
      (s) =>
        s.changeKey.toLowerCase().includes(q) ||
        s.title.toLowerCase().includes(q) ||
        s.targetPaths.some((p) => p.toLowerCase().includes(q)),
    );
  }, [statusFilter, activeSpecs, archivedSpecs, specs, search]);

  useEffect(() => {
    setSelectedIds([]);
    setOverlapPreview(null);
  }, [activeProjectId]);

  useEffect(() => {
    if (selectedIds.length === 0) {
      setOverlapPreview(null);
      return;
    }
    const chosen = specs
      .filter((s) => selectedIds.includes(s.id))
      .map((s) => ({ changeKey: s.changeKey, targetPaths: s.targetPaths }));
    if (chosen.length === 0) return;

    let cancelled = false;
    void api
      .checkBatchOverlap(chosen)
      .then((res) => {
        if (!cancelled) setOverlapPreview(res);
      })
      .catch(() => {
        if (!cancelled) setOverlapPreview(null);
      });
    return () => {
      cancelled = true;
    };
  }, [api, selectedIds, specs]);

  async function handleSync(): Promise<void> {
    if (!activeProjectId) return;
    setSyncing(true);
    try {
      const res = await api.syncSpecs(activeProjectId);
      await queryClient.invalidateQueries({ queryKey: ['specs', activeProjectId] });
      const createdCount = res.created?.length ?? 0;
      const unchangedCount = res.unchanged?.length ?? 0;
      const rejectedCount = res.rejected?.length ?? 0;
      pushToast(
        'ok',
        `Synced OpenSpecs from Git (${createdCount} created, ${unchangedCount} unchanged, ${rejectedCount} rejected).`,
      );
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : 'Git spec sync failed.');
    } finally {
      setSyncing(false);
    }
  }

  async function handleDispatch(): Promise<void> {
    if (!activeProjectId || selectedIds.length === 0) return;
    setDispatching(true);
    try {
      await api.dispatchBatch(
        buildBatchDispatchPayload({
          projectId: activeProjectId,
          specIds: selectedIds,
          templateSlug: selectedTemplate,
          backendOverride,
          modelOverride,
          reviewerModelOverride,
        }),
      );
      setSelectedIds([]);
      setWaveDrawerOpen(false);
      await queryClient.invalidateQueries({ queryKey: ['runs'] });
      pushToast('ok', `Dispatched ${selectedIds.length} OpenSpec(s) into isolated delivery runs.`);
      navigate('/fleet');
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : 'Batch dispatch failed.');
    } finally {
      setDispatching(false);
    }
  }

  async function handleCompileDraft(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    setCompiling(true);
    try {
      const draft = await api.compileIssueDraft({
        issueNumber: draftInput.issueNumber.trim(),
        title: draftInput.title.trim(),
        body: draftInput.body,
        targetPaths: draftInput.targetPaths
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        verificationCommands: draftInput.verificationCommands
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      });
      setCompiledDraft(draft);
      pushToast('ok', `Compiled draft openspec/changes/${draft.changeKey}/ (commit to Git for SSOT sync).`);
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : 'Failed to compile OpenSpec draft.');
    } finally {
      setCompiling(false);
    }
  }

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  if (!activeProject) {
    return (
      <div className="p-6 max-w-[1200px] mx-auto">
        <EmptyState
          icon={FileCode2}
          title="No Git repository connected"
          description="Register a GitHub, GitHub Enterprise, GitLab, or Gitea repository to discover and freeze Repo-Native OpenSpecs."
          action={
            <Button variant="primary" size="sm" onClick={() => openSettings('repos')}>
              Register Repository
            </Button>
          }
        />
      </div>
    );
  }

  return (
    <div className="p-6 max-w-[1440px] mx-auto space-y-5 pb-24">
      {/* Header */}
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-[20px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
            Repo-Native OpenSpecs
          </h1>
          <p className="text-[12.5px] text-[var(--text-secondary)] mt-0.5">
            Discovered from <code className="font-mono-tabular">openspec/changes/*</code> in{' '}
            <code className="font-mono-tabular text-[var(--text-primary)]">{activeProject.forgeRepoId}</code>.
            Select frozen specs below to plan parallel waves and dispatch runs.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="secondary" size="sm" onClick={() => setCompilerOpen(true)}>
            <Sparkles className="h-3.5 w-3.5" />
            Compile Issue Draft
          </Button>
          <Button variant="primary" size="sm" loading={syncing} onClick={() => void handleSync()}>
            <RefreshCw className="h-3.5 w-3.5" />
            Sync from Git
          </Button>
        </div>
      </div>

      {/* Filter & Search Toolbar */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="inline-flex rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-recessed)] p-0.5">
          {[
            { id: 'active' as const, label: `Active (${activeSpecs.length})` },
            { id: 'archived' as const, label: `Archived (${archivedSpecs.length})` },
            { id: 'all' as const, label: `All (${specs.length})` },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setStatusFilter(tab.id)}
              className={cn(
                'rounded-[var(--radius-xs)] px-2.5 py-1 text-[12px] font-medium cursor-pointer transition-colors',
                statusFilter === tab.id
                  ? 'bg-[var(--surface-active)] text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
              )}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {frozenSpecs.length > 0 && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() =>
                setSelectedIds(
                  selectedIds.length === frozenSpecs.length ? [] : frozenSpecs.map((s) => s.id),
                )
              }
            >
              {selectedIds.length === frozenSpecs.length
                ? 'Clear Selection'
                : `Select All Frozen (${frozenSpecs.length})`}
            </Button>
          )}
          <div className="relative w-[260px]">
            <Search className="h-3.5 w-3.5 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search change key or path..."
              className="pl-8"
            />
          </div>
        </div>
      </div>

      {/* Specs Table */}
      {specsQuery.isLoading ? (
        <div className="surface-card p-8 text-center text-[13px] text-[var(--text-muted)]">
          Loading OpenSpecs...
        </div>
      ) : visibleSpecs.length === 0 ? (
        <EmptyState
          icon={FileCode2}
          title="No OpenSpecs found in this view"
          description="Push an OpenSpec change contract under openspec/changes/<id>/ in your source repository and click Sync from Git."
          action={
            <Button variant="primary" size="sm" loading={syncing} onClick={() => void handleSync()}>
              <RefreshCw className="h-3.5 w-3.5" />
              Sync from Git
            </Button>
          }
        />
      ) : (
        <div className="surface-card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[var(--border-subtle)] bg-[var(--surface-recessed)]/60 text-[11px] font-semibold uppercase tracking-[0.04em] text-[var(--text-muted)]">
                  <th className="py-2.5 pl-4 pr-2 w-9"></th>
                  <th className="py-2.5 px-3">Change Key &amp; Title</th>
                  <th className="py-2.5 px-3">State / Size</th>
                  <th className="py-2.5 px-3">Source Commit</th>
                  <th className="py-2.5 px-3">Target Paths</th>
                  <th className="py-2.5 px-4 text-right">Pre-Flight</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {visibleSpecs.map((spec) => {
                  const canSelect = spec.state === 'frozen';
                  const checked = selectedIds.includes(spec.id);
                  return (
                    <tr
                      key={spec.id}
                      onClick={() => setInspectSpec(spec)}
                      className={cn(
                        'cursor-pointer transition-colors',
                        checked ? 'bg-[var(--accent-primary-muted)]/60' : 'hover:bg-[var(--surface-hover)]',
                      )}
                    >
                      <td
                        className="py-2.5 pl-4 pr-2"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={!canSelect}
                          title={canSelect ? 'Select for batch wave dispatch' : 'Only FROZEN specs can be dispatched'}
                          onChange={() => toggleSelect(spec.id)}
                          className="h-3.5 w-3.5 accent-[var(--accent-primary)] cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed"
                        />
                      </td>
                      <td className="py-2.5 px-3 max-w-[380px]">
                        <div className="font-mono-tabular text-[13px] font-medium text-[var(--text-primary)] truncate">
                          {spec.changeKey}
                        </div>
                        <div className="text-[12px] text-[var(--text-secondary)] truncate">{spec.title}</div>
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="flex items-center gap-1.5">
                          <Badge
                            variant={
                              spec.state === 'frozen'
                                ? 'attested'
                                : spec.state === 'archived'
                                  ? 'neutral'
                                  : 'warning'
                            }
                          >
                            {spec.state.toUpperCase()} · r{spec.revision}
                          </Badge>
                          <Badge
                            variant={
                              spec.lint.sizeClass === 'XL' || spec.lint.sizeClass === 'Oversized'
                                ? 'danger'
                                : spec.lint.sizeClass === 'L'
                                  ? 'warning'
                                  : 'neutral'
                            }
                            className="font-mono-tabular"
                          >
                            {spec.lint.sizeClass}
                          </Badge>
                        </div>
                      </td>
                      <td className="py-2.5 px-3" onClick={(e) => e.stopPropagation()}>
                        <ShaPill label="SRC" sha={spec.sourceSha} length={10} />
                      </td>
                      <td className="py-2.5 px-3 max-w-[260px]">
                        <div className="font-mono-tabular text-[11.5px] text-[var(--text-muted)] truncate">
                          {spec.targetPaths.length > 0 ? spec.targetPaths.join(', ') : '—'}
                        </div>
                      </td>
                      <td className="py-2.5 px-4 text-right">
                        {spec.lint.issues.length > 0 ? (
                          <Badge variant="warning">
                            <AlertTriangle className="h-3 w-3" />
                            {spec.lint.issues.length} issue{spec.lint.issues.length === 1 ? '' : 's'}
                          </Badge>
                        ) : (
                          <Badge variant="success">READY</Badge>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Floating Batch Wave Dispatch Bar */}
      {selectedIds.length > 0 && (
        <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-30 w-[calc(100vw-2rem)] max-w-[920px] rounded-[var(--radius-lg)] border border-[var(--accent-primary-border)] bg-[var(--surface-elevated)] px-4 py-3 shadow-[var(--shadow-popover)] flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2.5">
            <Badge variant="accent" className="font-mono-tabular">
              {selectedIds.length} selected
            </Badge>
            {overlapPreview && (
              <Badge variant={overlapPreview.conflictCount > 0 ? 'warning' : 'success'} dot>
                {overlapPreview.waves.length} wave{overlapPreview.waves.length === 1 ? '' : 's'} ·{' '}
                {overlapPreview.conflictCount} conflict{overlapPreview.conflictCount === 1 ? '' : 's'}
              </Badge>
            )}
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <Select
              value={selectedTemplate}
              onChange={(e) => setSelectedTemplate(e.target.value)}
              className="w-[180px] h-7 text-[12px]"
              aria-label="SOP Workflow Template"
            >
              {templates.map((t) => (
                <option key={t.id} value={t.slug}>
                  {t.slug} (v{t.version})
                </option>
              ))}
            </Select>
            <Select
              value={backendOverride}
              onChange={(e) => setBackendOverride(e.target.value)}
              className="w-[140px] h-7 text-[12px]"
              aria-label="Agent Backend Override"
            >
              <option value="">Backend: Default</option>
              <option value="codex">codex</option>
              <option value="claude-code">claude-code</option>
              <option value="opencode">opencode</option>
              <option value="internal-cli">internal-cli</option>
              <option value="demo">demo</option>
            </Select>
            <Input
              value={modelOverride}
              onChange={(e) => setModelOverride(e.target.value)}
              placeholder="Model override (optional)"
              className="w-[165px] h-7 text-[12px]"
            />
            {supportsReviewerModelOverride(selectedTemplate) && (
              <Input
                value={reviewerModelOverride}
                onChange={(e) => setReviewerModelOverride(e.target.value)}
                aria-label="Reviewer Model Override"
                placeholder="Reviewer model (e.g. auto/gpt-5.6-sol)"
                className="w-[195px] h-7 text-[12px]"
              />
            )}
            <Button size="sm" variant="secondary" onClick={() => setWaveDrawerOpen(true)}>
              <Layers className="h-3.5 w-3.5" />
              Preview Waves
            </Button>
            <Button size="sm" variant="primary" loading={dispatching} onClick={() => void handleDispatch()}>
              <Play className="h-3.5 w-3.5" />
              Dispatch ({selectedIds.length})
            </Button>
          </div>
        </div>
      )}

      {/* Spec Inspector Drawer */}
      <Drawer
        open={Boolean(inspectSpec)}
        onOpenChange={(open) => !open && setInspectSpec(null)}
        title={inspectSpec?.changeKey ?? ''}
        subtitle={inspectSpec?.title}
      >
        {inspectSpec && (
          <div className="space-y-4">
            <div className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--surface-recessed)] p-3 space-y-2 text-[12px]">
              <div className="flex items-center gap-1.5 text-[var(--text-secondary)]">
                <GitCommitHorizontal className="h-3.5 w-3.5" />
                <span>Repo-Native SSOT Path:</span>
                <code className="font-mono-tabular text-[var(--text-primary)]">
                  openspec/changes/{inspectSpec.changeKey}/
                </code>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <ShaPill label="SRC" sha={inspectSpec.sourceSha} length={12} />
                <ShaPill label="BUNDLE" sha={inspectSpec.bundleSha} length={12} />
              </div>
            </div>

            <div>
              <div className="text-[11px] font-semibold uppercase tracking-[0.04em] text-[var(--text-muted)] mb-1.5">
                Declared Target Paths ({inspectSpec.targetPaths.length})
              </div>
              {inspectSpec.targetPaths.length === 0 ? (
                <div className="text-[12px] text-[var(--text-muted)]">No target paths declared.</div>
              ) : (
                <div className="space-y-1">
                  {inspectSpec.targetPaths.map((p) => (
                    <div
                      key={p}
                      className="rounded-[var(--radius-xs)] border border-[var(--border-subtle)] bg-[var(--surface-recessed)] px-2.5 py-1 font-mono-tabular text-[12px] text-[var(--text-primary)]"
                    >
                      {p}
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div>
              <div className="text-[11px] font-semibold uppercase tracking-[0.04em] text-[var(--text-muted)] mb-1.5">
                Pre-Flight Lint ({inspectSpec.lint.issues.length})
              </div>
              {inspectSpec.lint.issues.length === 0 ? (
                <Badge variant="success" dot>
                  All pre-flight checks passed ({inspectSpec.lint.sizeClass})
                </Badge>
              ) : (
                <div className="space-y-1.5">
                  {inspectSpec.lint.issues.map((iss, idx) => (
                    <div
                      key={idx}
                      className="rounded-[var(--radius-sm)] border border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] px-3 py-2 text-[12px] text-[var(--status-warning-fg)]"
                    >
                      <code className="font-mono-tabular font-semibold">[{iss.code}]</code> {iss.message}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </Drawer>

      {/* Wave Barrier Preview Drawer */}
      <Drawer
        open={waveDrawerOpen}
        onOpenChange={setWaveDrawerOpen}
        title="Batch Wave Execution Plan"
        subtitle="Enforced path-overlap barrier across selected frozen OpenSpecs"
        width="lg"
        headerActions={
          <Button size="sm" variant="primary" loading={dispatching} onClick={() => void handleDispatch()}>
            <Play className="h-3.5 w-3.5" />
            Dispatch ({selectedIds.length})
          </Button>
        }
      >
        {overlapPreview ? (
          <WaveBarrierVisualizer preview={overlapPreview} />
        ) : (
          <div className="text-[13px] text-[var(--text-muted)]">Computing path overlap matrix...</div>
        )}
      </Drawer>

      {/* Issue-to-OpenSpec Draft Compiler Drawer */}
      <Drawer
        open={compilerOpen}
        onOpenChange={setCompilerOpen}
        title="Issue → OpenSpec Draft Compiler"
        subtitle="Generates a local draft to commit to Git — never bypasses Repo-Native SSOT"
        width="lg"
      >
        <div className="space-y-4">
          <div className="rounded-[var(--radius-sm)] border border-[var(--status-info-border)] bg-[var(--status-info-bg)] px-3 py-2 text-[12px] text-[var(--status-info-fg)]">
            Generated files are drafts only. Commit them under <code>openspec/changes/&lt;id&gt;/</code> in your
            Git repository and click <strong>Sync from Git</strong> to freeze at an exact <code>source_sha</code>.
          </div>

          <form onSubmit={(e) => void handleCompileDraft(e)} className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div>
                <label className="block text-[11.5px] text-[var(--text-secondary)] mb-1">Issue #</label>
                <Input
                  value={draftInput.issueNumber}
                  onChange={(e) => setDraftInput({ ...draftInput, issueNumber: e.target.value })}
                  required
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-[11.5px] text-[var(--text-secondary)] mb-1">Title</label>
                <Input
                  value={draftInput.title}
                  onChange={(e) => setDraftInput({ ...draftInput, title: e.target.value })}
                  placeholder="Add rate limiter to webhook handler"
                  required
                />
              </div>
            </div>

            <div>
              <label className="block text-[11.5px] text-[var(--text-secondary)] mb-1">
                Target Paths (comma-separated)
              </label>
              <Input
                value={draftInput.targetPaths}
                onChange={(e) => setDraftInput({ ...draftInput, targetPaths: e.target.value })}
                placeholder="src/webhook.ts, tests/webhook.test.ts"
              />
            </div>

            <div>
              <label className="block text-[11.5px] text-[var(--text-secondary)] mb-1">
                Verification Commands (comma-separated)
              </label>
              <Input
                value={draftInput.verificationCommands}
                onChange={(e) => setDraftInput({ ...draftInput, verificationCommands: e.target.value })}
              />
            </div>

            <div>
              <label className="block text-[11.5px] text-[var(--text-secondary)] mb-1">
                Issue Body &amp; Acceptance Criteria
              </label>
              <Textarea
                rows={4}
                value={draftInput.body}
                onChange={(e) => setDraftInput({ ...draftInput, body: e.target.value })}
                placeholder="Paste issue description and checklist (- [ ] ...)"
                required
              />
            </div>

            <Button type="submit" variant="primary" loading={compiling}>
              <Sparkles className="h-3.5 w-3.5" />
              Compile Draft Files
            </Button>
          </form>

          {compiledDraft && (
            <div className="space-y-2.5 border-t border-[var(--border-subtle)] pt-4">
              <div className="flex items-center justify-between">
                <code className="font-mono-tabular text-[12.5px] font-semibold text-[var(--text-primary)]">
                  openspec/changes/{compiledDraft.changeKey}/
                </code>
                <Badge variant={compiledDraft.lint.ready ? 'success' : 'warning'}>
                  {compiledDraft.lint.ready ? 'LINT READY' : 'DRAFT'} · {compiledDraft.lint.sizeClass}
                </Badge>
              </div>
              {Object.entries(compiledDraft.files).map(([filePath, content]) => (
                <details
                  key={filePath}
                  open={filePath.endsWith('proposal.md')}
                  className="rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-recessed)] overflow-hidden"
                >
                  <summary className="flex items-center justify-between px-3 py-2 cursor-pointer text-[12px]">
                    <code className="font-mono-tabular text-[var(--text-primary)]">{filePath}</code>
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={(e) => {
                        e.preventDefault();
                        void navigator.clipboard?.writeText(content);
                        pushToast('ok', `Copied ${filePath}`);
                      }}
                    >
                      <Copy className="h-3 w-3" />
                      Copy
                    </Button>
                  </summary>
                  <pre className="border-t border-[var(--border-subtle)] p-3 text-[11.5px] font-mono-tabular overflow-x-auto text-[var(--text-secondary)]">
                    {content}
                  </pre>
                </details>
              ))}
            </div>
          )}
        </div>
      </Drawer>
    </div>
  );
}
