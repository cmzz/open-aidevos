import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Copy,
  FileCode2,
  FileText,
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
import { useI18n } from '../../lib/i18n';
import type { CompiledIssueDraft, OverlapPreview, SpecRevision } from '../../lib/types';
import { useWorkspace } from '../../lib/workspace';
import { buildBatchDispatchPayload, supportsReviewerModelOverride } from './dispatch-payload';

const DEFAULT_BACKEND_OPTIONS = [
  { id: 'codex', label: 'codex' },
  { id: 'claude-code', label: 'claude-code' },
  { id: 'opencode', label: 'opencode' },
  { id: 'internal-cli', label: 'internal-cli' },
  { id: 'demo', label: 'demo' },
];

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
  const { isZh, t } = useI18n();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [statusFilter, setStatusFilter] = useState<'active' | 'archived' | 'all'>('active');
  const [search, setSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [inspectSpec, setInspectSpec] = useState<SpecRevision | null>(null);
  const [activeSpecFile, setActiveSpecFile] = useState('');
  const [syncing, setSyncing] = useState(false);

  // Batch Dispatch Controls
  const [selectedTemplate, setSelectedTemplate] = useState('standard-feature');
  const [selectedPresetId, setSelectedPresetId] = useState('');
  const [backendOverride, setBackendOverride] = useState(defaultBackend);
  const [modelOverride, setModelOverride] = useState(defaultModel);
  const [reviewerModelOverride, setReviewerModelOverride] = useState('');
  const [gatewayRoute, setGatewayRoute] = useState('');
  const [wireApi, setWireApi] = useState('');
  const [reviewerGatewayRoute, setReviewerGatewayRoute] = useState('');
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
  const intakesQuery = useQuery({
    queryKey: ['issue-intakes', activeProjectId],
    queryFn: () => api.listIssueIntakes(activeProjectId!),
    enabled: Boolean(activeProjectId),
  });
  const orgSettingsQuery = useQuery({
    queryKey: ['org-settings'],
    queryFn: () => api.getOrgSettings(),
  });
  const runtimeCapabilitiesQuery = useQuery({
    queryKey: ['runtime-capabilities'],
    queryFn: () => api.getRuntimeCapabilities(),
  });
  const intakeByChangeKey = useMemo(() => {
    const map = new Map<string, { externalId: string; title: string; url: string | null }>();
    for (const intake of intakesQuery.data ?? []) {
      const info = {
        externalId: intake.issueNumber,
        title: intake.title,
        url: intake.issueUrl ?? null,
      };
      if (intake.reservedChangeKey) {
        map.set(intake.reservedChangeKey, info);
      }
      const decomposed = Array.isArray(intake.metadata?.decomposedChangeKeys)
        ? (intake.metadata?.decomposedChangeKeys as unknown[]).map(String)
        : [];
      for (const ck of decomposed) map.set(ck, info);
    }
    return map;
  }, [intakesQuery.data]);
  const specFilesQuery = useQuery({
    queryKey: ['spec-files', activeProjectId, inspectSpec?.id],
    queryFn: () => api.getSpecFiles(activeProjectId!, inspectSpec!.id),
    enabled: Boolean(activeProjectId && inspectSpec),
  });

  const specs = specsQuery.data ?? [];
  const routingPresets = orgSettingsQuery.data?.routingPresets ?? [];
  const backendOptions =
    runtimeCapabilitiesQuery.data?.backends.map((backend) => ({
      id: backend.id,
      label: backend.label,
    })) ?? DEFAULT_BACKEND_OPTIONS;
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
    if (!inspectSpec) {
      setActiveSpecFile('');
      return;
    }
    const files = specFilesQuery.data?.files ?? [];
    if (!files.some((file) => file.path === activeSpecFile)) {
      setActiveSpecFile(files[0]?.path ?? '');
    }
  }, [activeSpecFile, inspectSpec, specFilesQuery.data]);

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
      pushToast('ok', `${t('common.success')} · ${createdCount + unchangedCount + rejectedCount}`);
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : t('errors.generic'));
    } finally {
      setSyncing(false);
    }
  }

  async function dispatchSpecIds(specIds: string[]): Promise<void> {
    if (!activeProjectId || specIds.length === 0) return;
    setDispatching(true);
    try {
      await api.dispatchBatch(
        buildBatchDispatchPayload({
          projectId: activeProjectId,
          specIds,
          templateSlug: selectedTemplate,
          backendOverride,
          modelOverride,
          reviewerModelOverride,
          gatewayRoute,
          wireApi,
          reviewerGatewayRoute,
        }),
      );
      setSelectedIds([]);
      setWaveDrawerOpen(false);
      setInspectSpec(null);
      await queryClient.invalidateQueries({ queryKey: ['runs'] });
      pushToast('ok', t('specs.dispatchReady'));
      navigate('/runs');
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : t('errors.generic'));
    } finally {
      setDispatching(false);
    }
  }

  async function handleDispatch(): Promise<void> {
    await dispatchSpecIds(selectedIds);
  }

  function applyRoutingPreset(presetId: string): void {
    setSelectedPresetId(presetId);
    const preset = routingPresets.find((candidate) => candidate.id === presetId);
    if (!preset) {
      setBackendOverride(defaultBackend);
      setModelOverride(defaultModel);
      setReviewerModelOverride('');
      setGatewayRoute('');
      setWireApi('');
      setReviewerGatewayRoute('');
      return;
    }
    setBackendOverride(preset.backend);
    setModelOverride(preset.model);
    setReviewerModelOverride(preset.reviewerModel ?? '');
    setGatewayRoute(preset.gatewayRoute ?? '');
    setWireApi(preset.wireApi ?? '');
    setReviewerGatewayRoute('');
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
      pushToast('ok', t('specs.compileDraft'));
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : t('errors.generic'));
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
          title={t('nav.noRepositories')}
          description={t('settings.repositoryDescription')}
          action={
            <Button variant="primary" size="sm" onClick={() => openSettings('repos')}>
              {t('settings.addRepository')}
            </Button>
          }
        />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-[1360px] px-5 py-6 space-y-5 pb-24">
      {/* Header */}
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-[20px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
            {t('specs.title')}
          </h1>
          <p className="text-[12.5px] text-[var(--text-secondary)] mt-0.5">
            {t('specs.subtitle')}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="secondary" size="sm" onClick={() => setCompilerOpen(true)}>
            <Sparkles className="h-3.5 w-3.5" />
            {t('specs.compileDraft')}
          </Button>
          <Button variant="primary" size="sm" loading={syncing} onClick={() => void handleSync()}>
            <RefreshCw className="h-3.5 w-3.5" />
            {t('specs.syncRepository')}
          </Button>
        </div>
      </div>

      {/* Filter & Search Toolbar */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="inline-flex rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-recessed)] p-0.5">
          {[
            { id: 'active' as const, label: t('specs.active', { count: activeSpecs.length }) },
            { id: 'archived' as const, label: t('specs.archived', { count: archivedSpecs.length }) },
            { id: 'all' as const, label: t('specs.all', { count: specs.length }) },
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
                ? t('common.clear')
                : t('common.selectAll')}
            </Button>
          )}
          <div className="relative w-[260px]">
            <Search className="h-3.5 w-3.5 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('specs.searchPlaceholder')}
              className="pl-8"
            />
          </div>
        </div>
      </div>

      {/* Specs Table */}
      {specsQuery.isLoading ? (
        <div className="surface-card p-8 text-center text-[13px] text-[var(--text-muted)]">
          {t('common.loading')}
        </div>
      ) : visibleSpecs.length === 0 ? (
        <EmptyState
          icon={FileCode2}
          title={t('specs.empty.title')}
          description={t('specs.empty.description')}
          action={
            <Button variant="primary" size="sm" loading={syncing} onClick={() => void handleSync()}>
              <RefreshCw className="h-3.5 w-3.5" />
              {t('specs.syncRepository')}
            </Button>
          }
        />
      ) : (
        <div className="surface-card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr
                  className={`border-b border-[var(--border-subtle)] bg-[var(--surface-recessed)]/60 text-[12px] font-semibold text-[var(--text-muted)] ${isZh ? '' : 'uppercase tracking-[0.04em]'}`}
                >
                  <th className="py-2.5 pl-4 pr-2 w-9"></th>
                  <th className="py-2.5 px-3">{t('specs.changeKeyAndTitle')}</th>
                  <th className="py-2.5 px-3">{isZh ? '来源溯源' : 'Source'}</th>
                  <th className="py-2.5 px-3">{t('specs.stateAndSize')}</th>
                  <th className="py-2.5 px-3">{t('specs.sourceCommit')}</th>
                  <th className="py-2.5 px-3">{t('specs.targetPaths')}</th>
                  <th className="py-2.5 px-4 text-right">{t('specs.preFlight')}</th>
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
                          title={canSelect ? t('specs.selectForDispatch') : t('specs.frozenOnly')}
                          onChange={() => toggleSelect(spec.id)}
                          className="h-3.5 w-3.5 accent-[var(--accent-primary)] cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed"
                        />
                      </td>
                      <td className="py-2.5 px-3 max-w-[360px]">
                        <div className="font-mono-tabular text-[13px] font-medium text-[var(--text-primary)] truncate">
                          {spec.changeKey}
                        </div>
                        <div className="text-[12px] text-[var(--text-secondary)] truncate">{spec.title}</div>
                      </td>
                      <td className="py-2.5 px-3" onClick={(e) => e.stopPropagation()}>
                        {(() => {
                          const linked = intakeByChangeKey.get(spec.changeKey);
                          if (linked) {
                            return (
                              <button
                                type="button"
                                onClick={() => navigate('/plans?tab=issues')}
                                title={linked.title}
                                className="inline-flex max-w-[160px] items-center gap-1 truncate rounded-[var(--radius-xs)] border border-[var(--status-info-border)] bg-[var(--status-info-bg)] px-2 py-0.5 font-mono-tabular text-[11px] font-medium text-[var(--status-info-fg)] hover:underline cursor-pointer"
                              >
                                Issue #{linked.externalId}
                              </button>
                            );
                          }
                          return (
                            <span className="inline-flex items-center rounded-[var(--radius-xs)] border border-[var(--border-subtle)] bg-[var(--surface-recessed)] px-2 py-0.5 font-mono-tabular text-[11px] text-[var(--text-muted)]">
                              Repo-Native
                            </span>
                          );
                        })()}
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
                            {spec.state === 'frozen'
                              ? t('specs.frozen')
                              : spec.state === 'archived'
                                ? t('specs.archivedState')
                                : t('specs.draft')}{' '}
                            · r{spec.revision}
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
                        <div className="font-mono-tabular text-[12px] text-[var(--text-muted)] truncate">
                          {spec.targetPaths.length > 0 ? spec.targetPaths.join(', ') : '—'}
                        </div>
                      </td>
                      <td className="py-2.5 px-4 text-right">
                        {spec.lint.issues.length > 0 ? (
                          <Badge variant="warning">
                            <AlertTriangle className="h-3 w-3" />
                            {t('specs.lintIssues')}: {spec.lint.issues.length}
                          </Badge>
                        ) : (
                          <Badge variant="success">{t('specs.ready')}</Badge>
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
              {t('common.selectedCount', { count: selectedIds.length })}
            </Badge>
            {overlapPreview && (
              <Badge variant={overlapPreview.conflictCount > 0 ? 'warning' : 'success'} dot>
                {t('specs.waveCount', { count: overlapPreview.waves.length })} ·{' '}
                {t('specs.conflictCount', { count: overlapPreview.conflictCount })}
              </Badge>
            )}
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <Select
              value={selectedPresetId}
              onChange={(event) => applyRoutingPreset(event.target.value)}
              className="w-[165px] h-7 text-[12px]"
              aria-label={isZh ? '路由预设' : 'Routing Preset'}
            >
              <option value="">{isZh ? '自定义路由' : 'Custom Routing'}</option>
              {routingPresets.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  {preset.name}
                </option>
              ))}
            </Select>
            <Select
              value={selectedTemplate}
              onChange={(e) => setSelectedTemplate(e.target.value)}
              className="w-[180px] h-7 text-[12px]"
              aria-label={t('specs.workflowTemplate')}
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
              aria-label={t('specs.backendOverride')}
            >
              <option value="">{t('specs.backendDefault')}</option>
              {backendOptions.map((backend) => (
                <option key={backend.id} value={backend.id}>
                  {backend.label}
                </option>
              ))}
            </Select>
            <Input
              value={modelOverride}
              onChange={(e) => setModelOverride(e.target.value)}
              placeholder={t('specs.modelOverride')}
              className="w-[165px] h-7 text-[12px]"
            />
            {supportsReviewerModelOverride(selectedTemplate) && (
              <Input
                value={reviewerModelOverride}
                onChange={(e) => setReviewerModelOverride(e.target.value)}
                aria-label={t('specs.reviewerModelOverride')}
                placeholder={t('specs.reviewerModelPlaceholder')}
                className="w-[195px] h-7 text-[12px]"
              />
            )}
            <Button size="sm" variant="secondary" onClick={() => setWaveDrawerOpen(true)}>
              <Layers className="h-3.5 w-3.5" />
              {t('specs.batchPlan')}
            </Button>
            <Button size="sm" variant="primary" loading={dispatching} onClick={() => void handleDispatch()}>
              <Play className="h-3.5 w-3.5" />
              {t('specs.dispatch')} ({selectedIds.length})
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
        headerActions={
          inspectSpec && (
            <Button
              size="sm"
              variant="primary"
              loading={dispatching}
              disabled={inspectSpec.state !== 'frozen'}
              title={
                inspectSpec.state === 'frozen'
                  ? t('specs.dispatchThisSpec')
                  : 'Only frozen specs can be dispatched / 仅可派发冻结规范'
              }
              onClick={() => void dispatchSpecIds([inspectSpec.id])}
            >
              <Play className="h-3.5 w-3.5" />
              {t('specs.dispatchThisSpec')}
            </Button>
          )
        }
      >
        {inspectSpec && (
          <div className="space-y-4">
            <div className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--surface-recessed)] p-3 space-y-2 text-[12px]">
              <div className="flex items-center gap-1.5 text-[var(--text-secondary)]">
                <GitCommitHorizontal className="h-3.5 w-3.5" />
                <span>{t('specs.repoNativePath')}:</span>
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
              <div className="mb-1.5 flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-muted)]">
                <FileText className="h-3.5 w-3.5" />
                {t('specs.files')}
              </div>
              {specFilesQuery.isLoading ? (
                <div className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--surface-recessed)] p-4 text-[12px] text-[var(--text-muted)]">
                  {t('specs.loadingFiles')}
                </div>
              ) : (specFilesQuery.data?.files.length ?? 0) === 0 ? (
                <div className="rounded-[var(--radius-sm)] border border-dashed border-[var(--border-default)] p-4 text-center text-[12px] text-[var(--text-muted)]">
                  {t('specs.noFiles')}
                </div>
              ) : (
                <div className="overflow-hidden rounded-[var(--radius-sm)] border border-[var(--border-default)]">
                  <div className="flex overflow-x-auto border-b border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-1">
                    {specFilesQuery.data?.files.map((file) => (
                      <button
                        key={file.path}
                        type="button"
                        onClick={() => setActiveSpecFile(file.path)}
                        className={`shrink-0 rounded-[var(--radius-xs)] px-2.5 py-1 text-[11.5px] font-mono-tabular cursor-pointer ${
                          activeSpecFile === file.path
                            ? 'bg-[var(--surface-active)] text-[var(--text-primary)]'
                            : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        {file.path}
                      </button>
                    ))}
                  </div>
                  <div className="border-b border-[var(--border-subtle)] px-3 py-1.5 text-[10.5px] text-[var(--text-muted)]">
                    {t('specs.reader')} · {activeSpecFile}
                  </div>
                  <pre className="max-h-[520px] overflow-auto whitespace-pre-wrap break-words bg-[var(--surface-recessed)] p-4 font-mono-tabular text-[12px] leading-[1.65] text-[var(--text-secondary)]">
                    {specFilesQuery.data?.files.find((file) => file.path === activeSpecFile)?.content ??
                      t('specs.noFiles')}
                  </pre>
                </div>
              )}
            </div>

            <div>
              <div
                className={`mb-1.5 text-[12px] font-semibold text-[var(--text-muted)] ${isZh ? '' : 'uppercase tracking-[0.04em]'}`}
              >
                {t('specs.targetPathScope')} ({inspectSpec.targetPaths.length})
              </div>
              {inspectSpec.targetPaths.length === 0 ? (
                <div className="text-[12px] text-[var(--text-muted)]">{t('specs.noTargetPaths')}</div>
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
              <div
                className={`mb-1.5 text-[12px] font-semibold text-[var(--text-muted)] ${isZh ? '' : 'uppercase tracking-[0.04em]'}`}
              >
                {t('specs.lintIssues')} ({inspectSpec.lint.issues.length})
              </div>
              {inspectSpec.lint.issues.length === 0 ? (
                <Badge variant="success" dot>
                  {t('specs.noLintIssues')} ({inspectSpec.lint.sizeClass})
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
        title={t('specs.batchPlan')}
        subtitle={t('specs.batchPlanSubtitle')}
        width="lg"
        headerActions={
          <Button size="sm" variant="primary" loading={dispatching} onClick={() => void handleDispatch()}>
            <Play className="h-3.5 w-3.5" />
            {t('specs.dispatch')} ({selectedIds.length})
          </Button>
        }
      >
        {overlapPreview ? (
          <WaveBarrierVisualizer preview={overlapPreview} />
        ) : (
          <div className="text-[13px] text-[var(--text-muted)]">{t('common.loading')}</div>
        )}
      </Drawer>

      {/* Issue-to-OpenSpec Draft Compiler Drawer */}
      <Drawer
        open={compilerOpen}
        onOpenChange={setCompilerOpen}
        title={t('specs.compileTitle')}
        subtitle={t('specs.compileDescription')}
        width="lg"
      >
        <div className="space-y-4">
          <div className="rounded-[var(--radius-sm)] border border-[var(--status-info-border)] bg-[var(--status-info-bg)] px-3 py-2 text-[12px] text-[var(--status-info-fg)]">
            {t('specs.generatedFiles')}: {t('specs.repoNativePath')}
          </div>

          <form onSubmit={(e) => void handleCompileDraft(e)} className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div>
                <label className="block text-[12px] text-[var(--text-secondary)] mb-1">
                  {t('issues.issueNumber')}
                </label>
                <Input
                  value={draftInput.issueNumber}
                  onChange={(e) => setDraftInput({ ...draftInput, issueNumber: e.target.value })}
                  required
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-[12px] text-[var(--text-secondary)] mb-1">
                  {t('common.title')}
                </label>
                <Input
                  value={draftInput.title}
                  onChange={(e) => setDraftInput({ ...draftInput, title: e.target.value })}
                  placeholder={t('common.title')}
                  required
                />
              </div>
            </div>

            <div>
              <label className="block text-[12px] text-[var(--text-secondary)] mb-1">
                {t('specs.targetPaths')}
              </label>
              <Input
                value={draftInput.targetPaths}
                onChange={(e) => setDraftInput({ ...draftInput, targetPaths: e.target.value })}
                placeholder="src/webhook.ts, tests/webhook.test.ts"
              />
            </div>

            <div>
              <label className="block text-[12px] text-[var(--text-secondary)] mb-1">
                {t('specs.verificationCommands')}
              </label>
              <Input
                value={draftInput.verificationCommands}
                onChange={(e) => setDraftInput({ ...draftInput, verificationCommands: e.target.value })}
              />
            </div>

            <div>
              <label className="block text-[12px] text-[var(--text-secondary)] mb-1">
                {t('common.description')}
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
              {t('specs.compileDraft')}
            </Button>
          </form>

          {compiledDraft && (
            <div className="space-y-2.5 border-t border-[var(--border-subtle)] pt-4">
              <div className="flex items-center justify-between">
                <code className="font-mono-tabular text-[12.5px] font-semibold text-[var(--text-primary)]">
                  openspec/changes/{compiledDraft.changeKey}/
                </code>
                <Badge variant={compiledDraft.lint.ready ? 'success' : 'warning'}>
                  {compiledDraft.lint.ready ? t('specs.ready') : t('specs.draft')} ·{' '}
                  {compiledDraft.lint.sizeClass}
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
                        pushToast('ok', t('common.copied'));
                      }}
                    >
                      <Copy className="h-3 w-3" />
                      {t('common.copy')}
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
