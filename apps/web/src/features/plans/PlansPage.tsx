import React, { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Layers, Network } from 'lucide-react';
import { useI18n } from '../../lib/i18n';
import { useWorkspace } from '../../lib/workspace';
import { IssuesPage } from '../issues/IssuesPage';

interface DeliveryPlanItemRecord {
  id: string;
  projectId: string;
  repoRole: string;
  waveIndex: number;
  state: string;
}

interface DeliveryPlanRecord {
  plan: {
    id: string;
    productId: string;
    requirementId: string;
    snapshotId: string;
    snapshotSha: string;
    unlockMode: string;
    state: string;
    createdAt: string;
  };
  items: DeliveryPlanItemRecord[];
}

export function PlansPage(): React.ReactElement {
  const { isZh } = useI18n();
  const { projects } = useWorkspace();
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab = searchParams.get('tab') === 'issues' ? 'issues' : 'plans';
  const [plans, setPlans] = useState<DeliveryPlanRecord[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (activeTab !== 'plans') return;
    setLoading(true);
    fetch('/api/v1/delivery-plans', { credentials: 'include' })
      .then((r) => (r.ok ? r.json() : { plans: [] }))
      .then((data: { plans?: DeliveryPlanRecord[] }) => setPlans(data.plans ?? []))
      .catch(() => setPlans([]))
      .finally(() => setLoading(false));
  }, [activeTab]);

  const projectMap = new Map(projects.map((p) => [p.id, p]));

  return (
    <div className="mx-auto max-w-[1360px] space-y-5 px-5 py-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-[20px] font-semibold tracking-tight text-[var(--text-primary)]">
            {isZh ? '跨仓交付计划与议题' : 'Delivery Plans & Issues'}
          </h1>
          <p className="mt-1 text-[13px] text-[var(--text-muted)]">
            {isZh
              ? '管理 1 需求快照 → N 仓库的跨仓波次编排，以及单仓 Issue → OpenSpec 接入流水线。'
              : 'Orchestrate 1 Requirement Snapshot → N Repo delivery waves alongside repo-level Issue → OpenSpec intake.'}
          </p>
        </div>
        <div className="flex items-center gap-1 rounded-lg bg-[var(--surface-card)] p-1 ring-1 ring-[var(--border-subtle)]">
          <button
            type="button"
            onClick={() => setSearchParams({})}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[12.5px] font-medium ${
              activeTab === 'plans'
                ? 'bg-[var(--surface-hover)] text-[var(--text-primary)]'
                : 'text-[var(--text-muted)]'
            }`}
          >
            <Network className="h-3.5 w-3.5" />
            {isZh ? `跨仓计划 (${plans.length})` : `Delivery Plans (${plans.length})`}
          </button>
          <button
            type="button"
            onClick={() => setSearchParams({ tab: 'issues' })}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[12.5px] font-medium ${
              activeTab === 'issues'
                ? 'bg-[var(--surface-hover)] text-[var(--text-primary)]'
                : 'text-[var(--text-muted)]'
            }`}
          >
            <Layers className="h-3.5 w-3.5" />
            {isZh ? '需求与议题 (Issues)' : 'Issues & Intakes'}
          </button>
        </div>
      </div>

      {activeTab === 'issues' ? (
        <IssuesPage />
      ) : loading ? (
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-card)] py-12 text-center text-[13px] text-[var(--text-muted)]">
          {isZh ? '加载跨仓交付计划中…' : 'Loading delivery plans…'}
        </div>
      ) : plans.length === 0 ? (
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-card)] py-16 text-center text-[13px] text-[var(--text-muted)]">
          {isZh
            ? '暂无跨仓交付计划。请在「产品与需求」页面确认需求快照后点击「派发跨仓计划」。'
            : 'No cross-repo delivery plans yet. Confirm a requirement snapshot in Products and click Create Delivery Plan.'}
        </div>
      ) : (
        <div className="space-y-3">
          {plans.map(({ plan, items }) => {
            const waves = new Map<number, DeliveryPlanItemRecord[]>();
            for (const item of items) {
              const bucket = waves.get(item.waveIndex) ?? [];
              bucket.push(item);
              waves.set(item.waveIndex, bucket);
            }
            const sortedWaveNumbers = [...waves.keys()].sort((a, b) => a - b);
            return (
              <div
                key={plan.id}
                className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-card)] p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[13px] font-semibold text-[var(--text-primary)]">
                        PLAN {plan.id.slice(0, 8)}
                      </span>
                      <span className="rounded bg-blue-500/10 px-2 py-0.5 text-[11px] font-medium text-blue-600 dark:text-blue-300">
                        {plan.state}
                      </span>
                      <span className="rounded bg-[var(--surface-canvas)] px-2 py-0.5 font-mono text-[11px] text-[var(--text-muted)]">
                        {plan.unlockMode}
                      </span>
                    </div>
                    <div className="mt-1 font-mono text-[11px] text-[var(--text-muted)]">
                      SNAPSHOT_SHA: {plan.snapshotSha.slice(0, 16)}… · {items.length} repos
                    </div>
                  </div>
                </div>
                <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                  {sortedWaveNumbers.map((waveNo) => (
                    <div
                      key={waveNo}
                      className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-3"
                    >
                      <div className="mb-2 text-[12px] font-semibold text-[var(--text-primary)]">
                        Wave {waveNo}
                      </div>
                      <div className="space-y-2">
                        {(waves.get(waveNo) ?? []).map((item) => {
                          const proj = projectMap.get(item.projectId);
                          return (
                            <div
                              key={item.id}
                              className="flex items-center justify-between rounded-md border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2.5 py-2 text-[12px]"
                            >
                              <span className="truncate font-mono text-[var(--text-primary)]">
                                {proj?.forgeRepoId ?? item.projectId.slice(0, 8)}
                              </span>
                              <span className="rounded bg-[var(--surface-canvas)] px-1.5 py-0.5 text-[10.5px] text-[var(--text-muted)]">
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
    </div>
  );
}
