import React, { useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { Activity, ArrowRight, RefreshCw, RotateCcw, Search, XCircle } from 'lucide-react';
import { GenerationBadge } from '../../components/domain/GenerationBadge';
import { ShaPill } from '../../components/domain/ShaPill';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { EmptyState } from '../../components/ui/EmptyState';
import { Input } from '../../components/ui/Input';
import { useToast } from '../../components/ui/Toast';
import { formatRunKindBadge } from '../../issue-pipeline';
import { cn } from '../../lib/cn';
import { useI18n } from '../../lib/i18n';
import { useWorkspace } from '../../lib/workspace';
import { formatSandboxStageLabel } from '../../log-format';

type FleetFilter = 'all' | 'awaiting_review' | 'running' | 'failed' | 'published';

function badgeVariantForRunState(state: string): 'success' | 'warning' | 'danger' | 'info' | 'neutral' {
  if (state === 'published') return 'success';
  if (state === 'awaiting_review' || state === 'publishing') return 'warning';
  if (state === 'failed' || state === 'cancelled') return 'danger';
  if (state === 'running' || state === 'queued') return 'info';
  return 'neutral';
}

export function FleetPage(): React.ReactElement {
  const { api, runs, runsLoading, runLiveStage } = useWorkspace();
  const { formatEnum, isZh, t } = useI18n();
  const { pushToast } = useToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();

  const filter = (searchParams.get('state') as FleetFilter) || 'all';
  const [query, setQuery] = useState(searchParams.get('q') ?? '');
  const [pendingAction, setPendingAction] = useState<string | null>(null);

  const counts = useMemo(() => {
    let awaiting = 0;
    let running = 0;
    let failed = 0;
    let published = 0;
    for (const r of runs) {
      if (r.state === 'awaiting_review') awaiting++;
      else if (r.state === 'queued' || r.state === 'running' || r.state === 'publishing') running++;
      else if (r.state === 'failed' || r.state === 'cancelled') failed++;
      else if (r.state === 'published') published++;
    }
    return { all: runs.length, awaiting, running, failed, published };
  }, [runs]);

  const filteredRuns = useMemo(() => {
    const q = query.trim().toLowerCase();
    const weight = (s: string) =>
      s === 'awaiting_review' ? 0 : s === 'running' || s === 'publishing' ? 1 : s === 'failed' ? 2 : 3;

    return [...runs]
      .filter((r) => {
        if (filter === 'awaiting_review') return r.state === 'awaiting_review';
        if (filter === 'running')
          return r.state === 'queued' || r.state === 'running' || r.state === 'publishing';
        if (filter === 'failed') return r.state === 'failed' || r.state === 'cancelled';
        if (filter === 'published') return r.state === 'published';
        return true;
      })
      .filter((r) => !q || r.specChangeKey.toLowerCase().includes(q) || r.id.toLowerCase().includes(q))
      .sort((a, b) => weight(a.state) - weight(b.state));
  }, [runs, filter, query]);

  const setFilter = (next: FleetFilter) => {
    const params = new URLSearchParams(searchParams);
    if (next === 'all') params.delete('state');
    else params.set('state', next);
    setSearchParams(params, { replace: true });
  };

  async function handleControl(
    event: React.MouseEvent,
    runId: string,
    action: 'retry' | 'cancel' | 'reconcile-publish',
  ): Promise<void> {
    event.stopPropagation();
    setPendingAction(`${runId}:${action}`);
    try {
      await api.controlRun(runId, action);
      await queryClient.invalidateQueries({ queryKey: ['runs'] });
      pushToast('ok', t('common.success'));
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : t('errors.generic'));
    } finally {
      setPendingAction(null);
    }
  }

  const kpis: Array<{ id: FleetFilter; label: string; count: number; accent: string }> = [
    { id: 'all', label: t('common.total'), count: counts.all, accent: 'text-[var(--text-primary)]' },
    { id: 'running', label: t('common.active'), count: counts.running, accent: 'text-[var(--status-info-fg)]' },
    { id: 'awaiting_review', label: t('runs.awaitingReview'), count: counts.awaiting, accent: 'text-[var(--status-warning-fg)]' },
    { id: 'failed', label: t('common.failed'), count: counts.failed, accent: 'text-[var(--status-danger-fg)]' },
    { id: 'published', label: t('runs.published'), count: counts.published, accent: 'text-[var(--status-success-fg)]' },
  ];

  return (
    <div className="mx-auto max-w-[1360px] px-5 py-6 space-y-5">
      {/* Page Header */}
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-[20px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
            {t('runs.title')}
          </h1>
          <p className="text-[12.5px] text-[var(--text-secondary)] mt-0.5">
            {t('runs.subtitle')}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void queryClient.invalidateQueries({ queryKey: ['runs'] })}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            {t('common.refresh')}
          </Button>
          <Button variant="primary" size="sm" onClick={() => navigate('/specs')}>
            {t('specs.batchDispatch')}
            <ArrowRight className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      {/* KPI Facet Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
        {kpis.map((kpi) => {
          const active = filter === kpi.id;
          return (
            <button
              key={kpi.id}
              type="button"
              onClick={() => setFilter(kpi.id)}
              className={cn(
                'rounded-[var(--radius-md)] border px-3.5 py-2.5 text-left cursor-pointer transition-colors',
                active
                  ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-muted)]'
                  : 'border-[var(--border-default)] bg-[var(--surface-elevated)] hover:bg-[var(--surface-hover)]',
              )}
            >
              <div className="text-[12px] text-[var(--text-secondary)]">{kpi.label}</div>
              <div className={cn('text-[20px] font-semibold font-mono-tabular mt-0.5', kpi.accent)}>
                {kpi.count}
              </div>
            </button>
          );
        })}
      </div>

      {/* Search & Filter Bar */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="relative w-full sm:w-[320px]">
          <Search className="h-3.5 w-3.5 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('common.search')}
            className="pl-8"
          />
        </div>
        <div className="text-[12px] font-mono-tabular text-[var(--text-muted)]">
          {t('common.itemCount', { count: filteredRuns.length })}
        </div>
      </div>

      {/* High-Density Run Table */}
      {runsLoading ? (
        <div className="surface-card p-8 text-center text-[13px] text-[var(--text-muted)]">
          {t('common.loading')}
        </div>
      ) : filteredRuns.length === 0 ? (
        <EmptyState
          icon={Activity}
          title={t('runs.empty.title')}
          description={t('runs.empty.description')}
          action={
            <Button variant="primary" size="sm" onClick={() => navigate('/specs')}>
              {t('nav.specs')}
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
                  <th className="py-2.5 px-4">{t('common.changeKey')}</th>
                  <th className="py-2.5 px-3">{t('runs.runKind')}</th>
                  <th className="py-2.5 px-3">{t('common.headSha')}</th>
                  <th className="py-2.5 px-3">{t('common.status')}</th>
                  <th className="py-2.5 px-4 text-right">{t('common.actions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {filteredRuns.map((run) => {
                  const runKind = formatRunKindBadge(run.runKind);
                  const liveStage = runLiveStage[run.id];
                  return (
                    <tr
                      key={run.id}
                      onClick={() => navigate(`/runs/${run.id}/g/${run.generation}`)}
                      className="hover:bg-[var(--surface-hover)] cursor-pointer transition-colors"
                    >
                      <td className="py-2.5 px-4">
                        <div className="font-mono-tabular text-[13px] font-medium text-[var(--text-primary)]">
                          {run.specChangeKey}
                        </div>
                        <div className="text-[12px] font-mono-tabular text-[var(--text-muted)] truncate max-w-[320px]">
                          {run.sourceRef}
                        </div>
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="flex items-center gap-1.5">
                          <Badge variant={runKind === 'SPEC' ? 'attested' : 'info'}>
                            {runKind === 'SPEC' ? t('runs.specBadge') : t('runs.implBadge')}
                          </Badge>
                          <GenerationBadge generation={run.generation} />
                        </div>
                      </td>
                      <td className="py-2.5 px-3">
                        <ShaPill label="HEAD" sha={run.headSha} length={10} />
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <Badge
                            variant={badgeVariantForRunState(run.state)}
                            dot
                            pulse={run.state === 'running' || run.state === 'publishing'}
                          >
                            {formatEnum('runState', run.state)}
                          </Badge>
                          {run.state === 'running' && liveStage && (
                            <Badge variant="success">{formatSandboxStageLabel(liveStage)}</Badge>
                          )}
                        </div>
                      </td>
                      <td className="py-2.5 px-4 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          {(run.state === 'failed' || run.state === 'cancelled') && (
                            <Button
                              size="xs"
                              variant="secondary"
                              loading={pendingAction === `${run.id}:retry`}
                              onClick={(e) => void handleControl(e, run.id, 'retry')}
                            >
                              <RotateCcw className="h-3 w-3" />
                              {t('runs.retryRun')}
                            </Button>
                          )}
                          {(run.state === 'queued' ||
                            run.state === 'running' ||
                            run.state === 'awaiting_review') && (
                            <Button
                              size="xs"
                              variant="danger"
                              loading={pendingAction === `${run.id}:cancel`}
                              onClick={(e) => void handleControl(e, run.id, 'cancel')}
                            >
                              <XCircle className="h-3 w-3" />
                              {t('common.cancel')}
                            </Button>
                          )}
                          {run.state === 'publishing' && (
                            <Button
                              size="xs"
                              variant="secondary"
                              loading={pendingAction === `${run.id}:reconcile-publish`}
                              onClick={(e) => void handleControl(e, run.id, 'reconcile-publish')}
                            >
                              {t('common.update')}
                            </Button>
                          )}
                          <Button
                            size="xs"
                            variant="ghost"
                            onClick={(e) => {
                              e.stopPropagation();
                              navigate(`/runs/${run.id}/g/${run.generation}`);
                            }}
                          >
                            {t('common.view')}
                            <ArrowRight className="h-3 w-3" />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
