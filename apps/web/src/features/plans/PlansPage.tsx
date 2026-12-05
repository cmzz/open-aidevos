import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, CheckCircle2, Layers, Network, Plus, Rocket } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { EmptyState } from '../../components/ui/EmptyState';
import { Modal } from '../../components/ui/Modal';
import { useToast } from '../../components/ui/Toast';
import { ApiError } from '../../lib/api';
import { useI18n } from '../../lib/i18n';
import type {
  DeliveryPlanItem,
  DeliveryPlanWithItems,
  Product,
  ProductTopology,
  RequirementSummary,
} from '../../lib/types';
import { useWorkspace } from '../../lib/workspace';
import { IssuesPage } from '../issues/IssuesPage';

const FIELD_CLS =
  'rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-recessed)] px-2.5 py-1.5 text-[12.5px] text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]';

export function PlansPage(): React.ReactElement {
  const { t } = useI18n();
  const { api, projects } = useWorkspace();
  const { pushToast } = useToast();
  const navigate = useNavigate();
  const { planId } = useParams<{ planId: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab = searchParams.get('tab') === 'issues' ? 'issues' : 'plans';

  const [plans, setPlans] = useState<DeliveryPlanWithItems[]>([]);
  const [selectedPlan, setSelectedPlan] = useState<DeliveryPlanWithItems | null>(null);
  const [requirementSlugs, setRequirementSlugs] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [planNotFound, setPlanNotFound] = useState(false);
  const [planLoadError, setPlanLoadError] = useState('');
  const [advancing, setAdvancing] = useState(false);

  // Cross-Repo Wave Orchestration Modal state
  const [orchestrateOpen, setOrchestrateOpen] = useState(false);
  const [products, setProducts] = useState<Product[]>([]);
  const [selectedProductId, setSelectedProductId] = useState('');
  const [topology, setTopology] = useState<ProductTopology | null>(null);
  const [requirements, setRequirements] = useState<RequirementSummary[]>([]);
  const [selectedReqId, setSelectedReqId] = useState('');
  const [selectedProjectIds, setSelectedProjectIds] = useState<string[]>([]);
  const [unlockMode, setUnlockMode] = useState<'on_pr_merged' | 'on_pr_attested'>('on_pr_merged');
  const [submitting, setSubmitting] = useState(false);

  async function loadPlans() {
    setLoading(true);
    try {
      const [items, reqs] = await Promise.all([
        api.listDeliveryPlans(),
        api.listRequirements({ includeArchived: true }),
      ]);
      setPlans(items);
      setRequirementSlugs(
        Object.fromEntries(reqs.map((requirement) => [requirement.id, requirement.slug])),
      );
    } catch {
      setPlans([]);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (activeTab === 'plans' && !planId) {
      void loadPlans();
    }
  }, [activeTab, planId]);

  useEffect(() => {
    if (!planId) {
      setSelectedPlan(null);
      setPlanNotFound(false);
      setPlanLoadError('');
      return;
    }
    setLoading(true);
    setPlanNotFound(false);
    setPlanLoadError('');
    Promise.all([
      api.getDeliveryPlan(planId),
      api.listRequirements({ includeArchived: true }),
    ])
      .then(([plan, reqs]) => {
        setSelectedPlan(plan);
        setRequirementSlugs(
          Object.fromEntries(reqs.map((requirement) => [requirement.id, requirement.slug])),
        );
      })
      .catch((error) => {
        setSelectedPlan(null);
        if (error instanceof ApiError && error.status === 404) {
          setPlanNotFound(true);
        } else {
          setPlanLoadError(error instanceof Error ? error.message : t('errors.generic'));
        }
      })
      .finally(() => setLoading(false));
  }, [api, planId, t]);

  // Load products when opening the Wave Orchestration modal
  useEffect(() => {
    if (!orchestrateOpen) return;
    api.listProducts({ includeArchived: true })
      .then((list) => {
        setProducts(list);
        if (!selectedProductId && list.length > 0) {
          setSelectedProductId(list[0]!.id);
        }
      })
      .catch(() => setProducts([]));
  }, [api, orchestrateOpen]);

  // Load topology + requirements for selected product
  useEffect(() => {
    if (!orchestrateOpen || !selectedProductId) return;
    Promise.all([
      api.getProduct(selectedProductId),
      api.listRequirements({ productId: selectedProductId, includeArchived: true }),
    ])
      .then(([topo, reqData]) => {
        setTopology(topo);
        setSelectedProjectIds((topo.members ?? []).map((m) => m.projectId));
        const reqs = reqData.filter((r) => Boolean(r.latestSnapshotId));
        setRequirements(reqs);
        setSelectedReqId(reqs[0]?.id ?? '');
      })
      .catch(() => {
        setTopology(null);
        setRequirements([]);
      });
  }, [api, orchestrateOpen, selectedProductId]);

  function toggleProjectSelection(projectId: string) {
    setSelectedProjectIds((prev) =>
      prev.includes(projectId) ? prev.filter((id) => id !== projectId) : [...prev, projectId],
    );
  }

  async function handleCreatePlan(e: React.FormEvent) {
    e.preventDefault();
    const req = requirements.find((r) => r.id === selectedReqId);
    if (!selectedProductId || !req || !req.latestSnapshotId || selectedProjectIds.length === 0) {
      pushToast('err', t('plans.selectValidation'));
      return;
    }
    setSubmitting(true);
    try {
      const created = await api.createDeliveryPlan({
        productId: selectedProductId,
        requirementId: req.id,
        snapshotId: req.latestSnapshotId,
        projectIds: selectedProjectIds,
        unlockMode,
      });
      setOrchestrateOpen(false);
      const errorDetails = created.errors
        .map((error) => `${error.itemId}: ${error.message}`)
        .join('\n');
      if (created.errors.length > 0) {
        pushToast('err', t('plans.createPartialErrors', {
          count: created.errors.length,
          details: errorDetails,
        }));
      } else {
        pushToast('ok', t('plans.createSuccess', { count: selectedProjectIds.length }));
      }
      await loadPlans();
      navigate(`/plans/${created.plan.id}`);
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : t('plans.createFailed'));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleAdvancePlan(plan: DeliveryPlanWithItems) {
    setAdvancing(true);
    try {
      const advanced = await api.advanceDeliveryPlan(plan.plan.id);
      setSelectedPlan({ plan: advanced.plan, items: advanced.items });
      const errorDetails = advanced.errors
        .map((error) => `${error.itemId}: ${error.message}`)
        .join('\n');
      if (advanced.errors.length > 0) {
        pushToast('err', t('plans.advancePartialErrors', {
          count: advanced.errors.length,
          details: errorDetails,
        }));
      } else {
        pushToast('ok', t('plans.advanceSuccess'));
      }
      await loadPlans();
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : t('plans.advanceFailed'));
    } finally {
      setAdvancing(false);
    }
  }

  function sourceRequirementPath(plan: DeliveryPlanWithItems['plan']): string {
    const slug = requirementSlugs[plan.requirementId] ?? '';
    return `/products?productId=${encodeURIComponent(plan.productId)}&slug=${encodeURIComponent(slug)}`;
  }

  function renderPlanDetail(planWithItems: DeliveryPlanWithItems): React.ReactElement {
    const { plan, items } = planWithItems;
    const waves = new Map<number, DeliveryPlanItem[]>();
    for (const item of items) {
      const bucket = waves.get(item.waveIndex) ?? [];
      bucket.push(item);
      waves.set(item.waveIndex, bucket);
    }
    const sortedWaveNumbers = [...waves.keys()].sort((a, b) => a - b);

    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-2">
            <Button variant="ghost" size="xs" onClick={() => navigate('/plans')}>
              <ArrowLeft className="h-3.5 w-3.5" />
              {t('plans.backToList')}
            </Button>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="font-mono-tabular text-[18px] font-semibold text-[var(--text-primary)]">
                PLAN {plan.id.slice(0, 8)}
              </h1>
              <span className="rounded-[var(--radius-xs)] border border-[var(--status-info-border)] bg-[var(--status-info-bg)] px-2 py-0.5 text-[11px] font-medium text-[var(--status-info-fg)]">
                {plan.state}
              </span>
              <span className="rounded-[var(--radius-xs)] bg-[var(--surface-recessed)] px-2 py-0.5 font-mono-tabular text-[11px] text-[var(--text-secondary)]">
                {plan.unlockMode}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-[var(--text-muted)]">
              <span className="rounded-[var(--radius-xs)] border border-[var(--border-default)] bg-[var(--surface-recessed)] px-2 py-0.5 font-mono-tabular">
                SNAPSHOT_SHA {plan.snapshotSha.slice(0, 16)}…
              </span>
              <Link
                to={sourceRequirementPath(plan)}
                className="font-medium text-[var(--accent-primary-text)] hover:underline"
              >
                {t('plans.sourceRequirement')}
              </Link>
            </div>
          </div>
          <Button
            variant="primary"
            size="sm"
            disabled={advancing}
            onClick={() => void handleAdvancePlan(planWithItems)}
          >
            <CheckCircle2 className="h-3.5 w-3.5" />
            {advancing ? t('plans.advancing') : t('plans.advance')}
          </Button>
        </div>

        <div className="space-y-3">
          {sortedWaveNumbers.map((waveNumber) => (
            <section
              key={waveNumber}
              className="surface-card overflow-hidden"
            >
              <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--surface-recessed)]/60 px-4 py-2.5">
                <div className="flex items-center gap-1.5 font-mono-tabular text-[12px] font-semibold text-[var(--text-secondary)]">
                  <Layers className="h-3.5 w-3.5" />
                  {t('plans.wave', { index: waveNumber })}
                </div>
                <span className="text-[11px] text-[var(--text-muted)]">
                  {t('plans.repoCount', { count: (waves.get(waveNumber) ?? []).length })}
                </span>
              </div>
              <div className="divide-y divide-[var(--border-subtle)]">
                {(waves.get(waveNumber) ?? []).map((item) => {
                  const project = projectMap.get(item.projectId);
                  return (
                    <div key={item.id} className="space-y-2 px-4 py-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="truncate font-mono-tabular text-[13px] font-medium text-[var(--text-primary)]">
                            {project?.forgeRepoId ?? item.projectId}
                          </div>
                          <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                            {t('plans.repoRole', { role: item.repoRole })}
                          </div>
                        </div>
                        <span className="rounded-[var(--radius-xs)] border border-[var(--border-default)] bg-[var(--surface-recessed)] px-2 py-0.5 font-mono-tabular text-[11px] text-[var(--text-secondary)]">
                          {item.state}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-[11px]">
                        <span className="font-mono-tabular text-[var(--text-muted)]">
                          ISSUE {item.issueIntakeId?.slice(0, 8) ?? '—'}
                        </span>
                        {item.implRunId ? (
                          <Link
                            to={`/runs/${encodeURIComponent(item.implRunId)}`}
                            className="rounded-[var(--radius-xs)] border border-[var(--border-default)] bg-[var(--surface-elevated)] px-2 py-0.5 font-mono-tabular text-[var(--accent-primary-text)] hover:underline"
                          >
                            RUN {item.implRunId.slice(0, 8)}
                          </Link>
                        ) : (
                          <span className="font-mono-tabular text-[var(--text-muted)]">RUN —</span>
                        )}
                      </div>
                      {item.pinnedUpstreamRefs.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[10.5px] text-[var(--text-muted)]">
                            {t('plans.pinnedUpstream')}
                          </span>
                          {item.pinnedUpstreamRefs.map((ref, refIndex) => {
                            const sha =
                              typeof ref.headSha === 'string'
                                ? ref.headSha
                                : typeof ref.upstreamHeadSha === 'string'
                                  ? ref.upstreamHeadSha
                                  : typeof ref.sha === 'string'
                                    ? ref.sha
                                    : null;
                            return (
                              <span
                                key={`${item.id}-pin-${refIndex}`}
                                title={JSON.stringify(ref)}
                                className="rounded-[var(--radius-xs)] border border-[var(--border-default)] bg-[var(--surface-recessed)] px-2 py-0.5 font-mono-tabular text-[10.5px] text-[var(--text-secondary)]"
                              >
                                {String(ref.upstreamProjectId ?? ref.projectId ?? 'upstream')} @{' '}
                                {sha ? sha.slice(0, 12) : t('plans.unresolved')}
                              </span>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      </div>
    );
  }

  const projectMap = new Map(projects.map((p) => [p.id, p]));

  return (
    <div className="mx-auto max-w-[1360px] space-y-5 px-5 py-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-[20px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
            {t('plans.title')}
          </h1>
          <p className="mt-0.5 text-[12.5px] text-[var(--text-secondary)]">
            {t('plans.subtitle')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-recessed)] p-0.5 text-[12px]">
            <button
              type="button"
              onClick={() => setSearchParams({})}
              className={`inline-flex items-center gap-1.5 rounded-[var(--radius-xs)] px-2.5 py-1 font-medium transition cursor-pointer ${
                activeTab === 'plans'
                  ? 'bg-[var(--surface-elevated)] text-[var(--text-primary)] shadow-[var(--shadow-control)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Network className="h-3.5 w-3.5" />
              {planId
                ? t('plans.planDetail')
                : t('plans.tabPlans', { count: plans.length })}
            </button>
            <button
              type="button"
              onClick={() => setSearchParams({ tab: 'issues' })}
              className={`inline-flex items-center gap-1.5 rounded-[var(--radius-xs)] px-2.5 py-1 font-medium transition cursor-pointer ${
                activeTab === 'issues'
                  ? 'bg-[var(--surface-elevated)] text-[var(--text-primary)] shadow-[var(--shadow-control)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Layers className="h-3.5 w-3.5" />
              {t('plans.tabIssues')}
            </button>
          </div>

          {activeTab === 'plans' && (
            <Button variant="primary" size="sm" onClick={() => setOrchestrateOpen(true)}>
              <Plus className="h-3.5 w-3.5" />
              {t('plans.orchestratePlan')}
            </Button>
          )}
        </div>
      </div>

      {activeTab === 'issues' ? (
        <IssuesPage embedded />
      ) : planId && selectedPlan ? (
        renderPlanDetail(selectedPlan)
      ) : planId && planNotFound ? (
        <EmptyState
          icon={Network}
          title={t('plans.notFoundTitle')}
          description={t('plans.notFoundDescription')}
          action={
            <Button variant="secondary" size="sm" onClick={() => navigate('/plans')}>
              <ArrowLeft className="h-3.5 w-3.5" />
              {t('plans.backToList')}
            </Button>
          }
        />
      ) : planId && planLoadError ? (
        <EmptyState
          icon={Network}
          title={t('plans.loadErrorTitle')}
          description={t('plans.loadErrorDescription', { message: planLoadError })}
          action={
            <Button variant="secondary" size="sm" onClick={() => window.location.reload()}>
              {t('common.retry')}
            </Button>
          }
        />
      ) : loading ? (
        <div className="surface-card py-12 text-center text-[13px] text-[var(--text-muted)]">
          {t('plans.loading')}
        </div>
      ) : plans.length === 0 ? (
        <EmptyState
          icon={Network}
          title={t('plans.emptyTitle')}
          description={t('plans.emptyDescription')}
          action={
            <Button variant="primary" size="sm" onClick={() => setOrchestrateOpen(true)}>
              <Rocket className="h-3.5 w-3.5" />
              {t('plans.emptyAction')}
            </Button>
          }
        />
      ) : (
        <div className="space-y-3">
          {plans.map(({ plan, items }) => {
            const waves = new Map<number, DeliveryPlanItem[]>();
            for (const item of items) {
              const bucket = waves.get(item.waveIndex) ?? [];
              bucket.push(item);
              waves.set(item.waveIndex, bucket);
            }
            const sortedWaveNumbers = [...waves.keys()].sort((a, b) => a - b);
            return (
              <div key={plan.id} className="surface-card space-y-3 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono-tabular text-[13px] font-semibold text-[var(--text-primary)]">
                        PLAN {plan.id.slice(0, 8)}
                      </span>
                      <span className="rounded-[var(--radius-xs)] border border-[var(--status-info-border)] bg-[var(--status-info-bg)] px-2 py-0.5 text-[11px] font-medium text-[var(--status-info-fg)]">
                        {plan.state}
                      </span>
                      <span className="font-mono-tabular text-[11.5px] text-[var(--text-muted)]">
                        {plan.unlockMode}
                      </span>
                    </div>
                    <div className="mt-1 font-mono-tabular text-[11.5px] text-[var(--text-muted)]">
                      SNAPSHOT_SHA: {plan.snapshotSha.slice(0, 16)}… ·{' '}
                      {t('plans.repoCount', { count: items.length })}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <Link
                      to={sourceRequirementPath(plan)}
                      className="text-[11px] font-medium text-[var(--accent-primary-text)] hover:underline"
                    >
                      {t('plans.sourceRequirement')} →
                    </Link>
                    <Button
                      variant="secondary"
                      size="xs"
                      onClick={() => navigate(`/plans/${plan.id}`)}
                    >
                      {t('plans.viewWaveDetails')}
                    </Button>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                  {sortedWaveNumbers.map((waveNum) => (
                    <div
                      key={waveNum}
                      className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--surface-recessed)]/60 p-3"
                    >
                      <div className="mb-2 font-mono-tabular text-[11.5px] font-semibold text-[var(--text-secondary)]">
                        {t('plans.wave', { index: waveNum })}
                      </div>
                      <div className="space-y-1.5">
                        {(waves.get(waveNum) ?? []).map((item) => {
                          const proj = projectMap.get(item.projectId);
                          return (
                            <div
                              key={item.id}
                              className="flex items-center justify-between rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-elevated)] px-2.5 py-2 text-[12px]"
                            >
                              <span className="truncate font-mono-tabular text-[var(--text-primary)]">
                                {proj?.forgeRepoId ?? item.projectId.slice(0, 8)}
                              </span>
                              <span className="shrink-0 text-[11px] text-[var(--text-muted)]">
                                {item.repoRole} · {item.state}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Cross-Repo Wave Orchestration Modal */}
      <Modal
        open={orchestrateOpen}
        onOpenChange={setOrchestrateOpen}
        title={t('plans.modalTitle')}
        description={t('plans.modalDescription')}
        size="lg"
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setOrchestrateOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button
              type="submit"
              form="orchestrate-plan-form"
              variant="primary"
              size="sm"
              loading={submitting}
              disabled={!selectedReqId || selectedProjectIds.length === 0}
            >
              <Rocket className="h-3.5 w-3.5" />
              {t('plans.startPlan')}
            </Button>
          </>
        }
      >
        <form id="orchestrate-plan-form" onSubmit={handleCreatePlan} className="space-y-4">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div className="space-y-1">
              <label className="text-[12px] font-medium text-[var(--text-secondary)]">
                {t('plans.selectProduct')}
              </label>
              <select
                value={selectedProductId}
                onChange={(e) => setSelectedProductId(e.target.value)}
                className={`h-8 w-full ${FIELD_CLS}`}
              >
                {products.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.slug})
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-[12px] font-medium text-[var(--text-secondary)]">
                {t('plans.selectRequirement')}
              </label>
              <select
                value={selectedReqId}
                onChange={(e) => setSelectedReqId(e.target.value)}
                className={`h-8 w-full ${FIELD_CLS}`}
              >
                {requirements.length === 0 ? (
                  <option value="">{t('plans.noPublishedSnapshots')}</option>
                ) : (
                  requirements.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.notes || r.slug} ({r.latestVersionLabel ?? t('plans.draft')})
                    </option>
                  ))
                )}
              </select>
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-[12px] font-medium text-[var(--text-secondary)]">
              {t('plans.unlockStrategy')}
            </label>
            <div className="grid grid-cols-2 gap-2 text-[12px]">
              {(
                [
                  [
                    'on_pr_merged',
                    t('plans.unlockMergedTitle'),
                    t('plans.unlockMergedDescription'),
                  ],
                  [
                    'on_pr_attested',
                    t('plans.unlockAttestedTitle'),
                    t('plans.unlockAttestedDescription'),
                  ],
                ] as const
              ).map(([mode, title, desc]) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setUnlockMode(mode)}
                  className={`rounded-[var(--radius-sm)] border p-2.5 text-left transition cursor-pointer ${
                    unlockMode === mode
                      ? 'border-[var(--border-focus)] bg-[var(--accent-primary-muted)]/40'
                      : 'border-[var(--border-default)] bg-[var(--surface-recessed)]/50 hover:bg-[var(--surface-hover)]'
                  }`}
                >
                  <div className="font-medium text-[var(--text-primary)]">{title}</div>
                  <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">{desc}</div>
                </button>
              ))}
            </div>
          </div>

          {topology && topology.waves.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-[12px]">
                <span className="font-medium text-[var(--text-secondary)]">
                  {t('plans.selectRepositories')}
                </span>
                <span className="font-mono-tabular text-[11px] text-[var(--text-muted)]">
                  {t('plans.selectedRepositories', {
                    selected: selectedProjectIds.length,
                    total: topology.members.length,
                  })}
                </span>
              </div>
              <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                {topology.waves.map((wave, idx) => (
                  <div
                    key={idx}
                    className="rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-recessed)]/50 p-3 space-y-1.5"
                  >
                    <div className="font-mono-tabular text-[11px] font-semibold text-[var(--text-muted)]">
                      {t('plans.wave', { index: idx + 1 })}
                    </div>
                    {wave.map((pid) => {
                      const member = topology.members.find((m) => m.projectId === pid);
                      const proj = projectMap.get(pid);
                      const checked = selectedProjectIds.includes(pid);
                      return (
                        <label
                          key={pid}
                          className="flex items-center justify-between gap-2 rounded-[var(--radius-xs)] border border-[var(--border-subtle)] bg-[var(--surface-elevated)] px-2.5 py-1.5 text-[12px] cursor-pointer"
                        >
                          <span className="inline-flex min-w-0 items-center gap-2">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleProjectSelection(pid)}
                            />
                            <span className="truncate font-mono-tabular text-[var(--text-primary)]">
                              {proj?.forgeRepoId ?? pid.slice(0, 8)}
                            </span>
                          </span>
                          <span className="shrink-0 font-mono-tabular text-[10.5px] text-[var(--text-muted)]">
                            {member?.repoRole ?? 'repo'}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>
          )}
        </form>
      </Modal>
    </div>
  );
}
