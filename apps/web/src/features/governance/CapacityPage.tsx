import React, { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Gauge, Lock, RefreshCw, ShieldCheck } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { EmptyState } from '../../components/ui/EmptyState';
import { useToast } from '../../components/ui/Toast';
import { useI18n } from '../../lib/i18n';
import type { UpdateCapacityPolicyInput } from '../../lib/types';
import { useWorkspace } from '../../lib/workspace';

export function CapacityPage({ embedded = false }: { embedded?: boolean }): React.ReactElement {
  const { api, runs } = useWorkspace();
  const queryClient = useQueryClient();
  const { pushToast } = useToast();
  const { isZh, t } = useI18n();
  const [reapingLeases, setReapingLeases] = useState(false);
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [releasingLockKey, setReleasingLockKey] = useState('');
  const [policyDraft, setPolicyDraft] = useState<UpdateCapacityPolicyInput>({
    maxConcurrentRuns: 10,
    maxConcurrentTasks: 20,
    maxReworkLoops: 2,
    sandboxTimeoutSec: 900,
    dailyTokenBudget: 10_000_000,
  });

  const capacityQuery = useQuery({
    queryKey: ['capacity'],
    queryFn: () => api.getCapacity(),
    refetchInterval: 10_000,
  });

  const snapshot = capacityQuery.data;
  const activeRuns = snapshot?.activeRuns ?? runs.filter((r) => r.state === 'running' || r.state === 'publishing').length;
  const queuedRuns = snapshot?.queuedRuns ?? runs.filter((r) => r.state === 'queued').length;
  const locks = snapshot?.activeLocks ?? [];
  const policies = snapshot?.quotaPolicies ?? [];

  useEffect(() => {
    const policy = snapshot?.quotaPolicies?.[0];
    if (!policy) return;
    setPolicyDraft({
      maxConcurrentRuns: policy.maxConcurrentRuns ?? 10,
      maxConcurrentTasks: policy.maxConcurrentTasks ?? 20,
      maxReworkLoops: policy.maxReworkLoops ?? 2,
      sandboxTimeoutSec: policy.sandboxTimeoutSec ?? 900,
      dailyTokenBudget: policy.dailyTokenBudget ?? 10_000_000,
    });
  }, [snapshot?.quotaPolicies]);

  async function reapExpiredLeases(): Promise<void> {
    setReapingLeases(true);
    try {
      const result = await api.reapExpiredLeases();
      const reapedCount = result.reapedTaskIds.length + result.pgReaped;
      await queryClient.invalidateQueries({ queryKey: ['capacity'] });
      pushToast('ok', t('runs.reclaimedCount', { count: reapedCount }));
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : t('errors.generic'));
    } finally {
      setReapingLeases(false);
    }
  }

  async function saveCapacityPolicy(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    setSavingPolicy(true);
    try {
      await api.updateCapacityPolicy(policyDraft);
      await queryClient.invalidateQueries({ queryKey: ['capacity'] });
      pushToast('ok', t('settings.capacityPolicySaved'));
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : t('settings.capacityPolicySaveFailed'));
    } finally {
      setSavingPolicy(false);
    }
  }

  async function releaseLock(lockKey: string): Promise<void> {
    setReleasingLockKey(lockKey);
    try {
      await api.releaseResourceLock(lockKey);
      await queryClient.invalidateQueries({ queryKey: ['capacity'] });
      pushToast('ok', t('settings.lockReleased'));
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : t('settings.lockReleaseFailed'));
    } finally {
      setReleasingLockKey('');
    }
  }

  return (
    <div className={embedded ? 'space-y-5' : 'p-6 max-w-[1440px] mx-auto space-y-5'}>
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-[20px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
            {t('settings.capacityPolicies')}
          </h1>
          <p className="text-[12.5px] text-[var(--text-secondary)] mt-0.5">
            {t('settings.capacityDescription')}
          </p>
        </div>
        <Button variant="secondary" size="sm" loading={reapingLeases} onClick={() => void reapExpiredLeases()}>
          <RefreshCw className="h-3.5 w-3.5" />
          {t('settings.reclaimExpiredLeases')}
        </Button>
      </div>

      {/* Live Engineering Telemetry Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="surface-card p-4">
          <div className="text-[12px] text-[var(--text-secondary)]">
            {t('runs.activeRuns', { count: activeRuns })}
          </div>
          <div className="text-[24px] font-semibold font-mono-tabular text-[var(--status-info-fg)] mt-1">
            {activeRuns}
          </div>
        </div>
        <div className="surface-card p-4">
          <div className="text-[12px] text-[var(--text-secondary)]">
            {t('runs.queuedRuns', { count: queuedRuns })}
          </div>
          <div className="text-[24px] font-semibold font-mono-tabular text-[var(--text-primary)] mt-1">
            {queuedRuns}
          </div>
        </div>
        <div className="surface-card p-4">
          <div className="text-[12px] text-[var(--text-secondary)]">{t('settings.resourceLocks')}</div>
          <div className="text-[24px] font-semibold font-mono-tabular text-[var(--status-warning-fg)] mt-1">
            {locks.length}
          </div>
        </div>
      </div>

      {/* Engineering Quota Policies */}
      <div className="surface-card p-5 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-[14px] font-semibold text-[var(--text-primary)]">
            <Gauge className="h-4 w-4 text-[var(--accent-primary-text)]" />
            {t('settings.capacityPolicies')}
          </div>
          <Badge variant="attested">
            <ShieldCheck className="h-3 w-3" />
            {t('settings.capacityPolicyOnly')}
          </Badge>
        </div>

        <form
          onSubmit={(event) => void saveCapacityPolicy(event)}
          className="rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-recessed)] p-3.5"
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-5">
            {([
              ['maxConcurrentRuns', t('settings.maxConcurrentRuns')],
              ['maxConcurrentTasks', t('settings.maxConcurrentTasks')],
              ['maxReworkLoops', t('settings.maxReworkLoops')],
              ['sandboxTimeoutSec', t('settings.sandboxTimeout')],
              ['dailyTokenBudget', t('settings.dailyTokenBudget')],
            ] as Array<[keyof UpdateCapacityPolicyInput, string]>).map(([field, label]) => (
              <label key={field} className="block">
                <span className="mb-1.5 block text-[12px] text-[var(--text-secondary)]">{label}</span>
                <input
                  type="number"
                  min={1}
                  step={1}
                  className="h-8 w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-canvas)] px-2.5 font-mono-tabular text-[13px] text-[var(--text-primary)] focus:border-[var(--border-focus)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary-muted)]"
                  value={policyDraft[field]}
                  onChange={(event) =>
                    setPolicyDraft((current) => ({
                      ...current,
                      [field]: Math.max(1, Number(event.target.value) || 1),
                    }))
                  }
                  required
                />
              </label>
            ))}
          </div>
          <Button type="submit" variant="primary" size="sm" className="mt-3" loading={savingPolicy}>
            {t('settings.saveCapacityPolicy')}
          </Button>
        </form>

        {policies.length === 0 ? (
          <p className="text-[12.5px] text-[var(--text-muted)]">
            {t('settings.capacityDescription')}
          </p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {policies.map((pol, idx) => (
              <div
                key={pol.id ?? idx}
                className="rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-recessed)] p-3.5 text-[12.5px] space-y-1.5"
              >
                <div className="font-semibold text-[var(--text-primary)]">
                  {t('common.name')}:{' '}
                  <span className="font-mono-tabular">{pol.scope ?? t('common.default')}</span>
                </div>
                <div className="grid grid-cols-2 gap-2 font-mono-tabular text-[12px] text-[var(--text-secondary)]">
                  <div>
                    {t('settings.maxConcurrentRuns')}: {pol.maxConcurrentRuns ?? '—'}
                  </div>
                  <div>
                    {t('settings.maxConcurrentTasks')}: {pol.maxConcurrentTasks ?? '—'}
                  </div>
                  <div>
                    {t('settings.maxReworkLoops')}: {pol.maxReworkLoops ?? '—'}
                  </div>
                  <div>
                    {t('settings.sandboxTimeout')}:{' '}
                    {pol.sandboxTimeoutSec === undefined
                      ? '—'
                      : t('settings.secondsSuffix', { value: pol.sandboxTimeoutSec })}
                  </div>
                  <div>
                    {t('settings.dailyTokenBudget')}: {pol.dailyTokenBudget ?? '—'}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Active Resource Locks */}
      <div className="space-y-2.5">
        <div className="flex items-center gap-2 text-[14px] font-semibold text-[var(--text-primary)]">
          <Lock className="h-4 w-4 text-[var(--status-warning-fg)]" />
          {t('settings.resourceLocks')}
        </div>
        {locks.length === 0 ? (
          <EmptyState
            icon={Lock}
            title={t('settings.noLocks')}
            description={t('settings.capacityDescription')}
          />
        ) : (
          <div className="surface-card overflow-hidden">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr
                  className={`border-b border-[var(--border-subtle)] bg-[var(--surface-recessed)]/60 text-[12px] font-semibold text-[var(--text-muted)] ${isZh ? '' : 'uppercase tracking-[0.04em]'}`}
                >
                  <th className="py-2.5 px-4">{t('settings.lockKey')}</th>
                  <th className="py-2.5 px-3">{t('settings.ownerRun')}</th>
                  <th className="py-2.5 px-3">{t('runs.leaseEpoch')}</th>
                  <th className="py-2.5 px-4 text-right">{t('runs.leaseUntil')}</th>
                  <th className="py-2.5 px-4 text-right">{t('common.actions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)] font-mono-tabular text-[12px]">
                {locks.map((lk) => (
                  <tr key={lk.lockKey}>
                    <td className="py-2.5 px-4 text-[var(--text-primary)]">{lk.lockKey}</td>
                    <td className="py-2.5 px-3 text-[var(--text-secondary)]">{lk.runId}</td>
                    <td className="py-2.5 px-3 text-[var(--text-secondary)]">e{lk.leaseEpoch ?? 0}</td>
                    <td className="py-2.5 px-4 text-right text-[var(--text-muted)]">
                      {lk.leaseUntil ? new Date(lk.leaseUntil).toLocaleTimeString() : '—'}
                    </td>
                    <td className="py-2.5 px-4 text-right">
                      <Button
                        size="xs"
                        variant="danger"
                        loading={releasingLockKey === lk.lockKey}
                        onClick={() => void releaseLock(lk.lockKey)}
                      >
                        <Lock className="h-3 w-3" />
                        {t('settings.releaseLock')}
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
