import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Gauge, Lock, RefreshCw, ShieldCheck } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { EmptyState } from '../../components/ui/EmptyState';
import { useToast } from '../../components/ui/Toast';
import { useWorkspace } from '../../lib/workspace';

export function CapacityPage(): React.ReactElement {
  const { api, runs } = useWorkspace();
  const queryClient = useQueryClient();
  const { pushToast } = useToast();
  const [reapingLeases, setReapingLeases] = useState(false);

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

  async function reapExpiredLeases(): Promise<void> {
    setReapingLeases(true);
    try {
      const result = await api.reapExpiredLeases();
      const reapedCount = result.reapedTaskIds.length + result.pgReaped;
      await queryClient.invalidateQueries({ queryKey: ['capacity'] });
      pushToast('ok', `Reaped ${reapedCount} expired lease${reapedCount === 1 ? '' : 's'}.`);
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : 'Failed to reap expired leases.');
    } finally {
      setReapingLeases(false);
    }
  }

  return (
    <div className="p-6 max-w-[1440px] mx-auto space-y-5">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-[20px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
            Capacity Guardrails &amp; Resource Locks
          </h1>
          <p className="text-[12.5px] text-[var(--text-secondary)] mt-0.5">
            Engineering concurrency policies (<code className="font-mono-tabular">quota_policies</code>) and active
            lexicographical <code className="font-mono-tabular">resource_locks</code> across isolated candidate branches.
          </p>
        </div>
        <Button variant="secondary" size="sm" loading={reapingLeases} onClick={() => void reapExpiredLeases()}>
          <RefreshCw className="h-3.5 w-3.5" />
          Reap Expired Leases
        </Button>
      </div>

      {/* Live Engineering Telemetry Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="surface-card p-4">
          <div className="text-[12px] text-[var(--text-secondary)]">Active Running / Publishing</div>
          <div className="text-[24px] font-semibold font-mono-tabular text-[var(--status-info-fg)] mt-1">
            {activeRuns}
          </div>
        </div>
        <div className="surface-card p-4">
          <div className="text-[12px] text-[var(--text-secondary)]">Queued Admission</div>
          <div className="text-[24px] font-semibold font-mono-tabular text-[var(--text-primary)] mt-1">
            {queuedRuns}
          </div>
        </div>
        <div className="surface-card p-4">
          <div className="text-[12px] text-[var(--text-secondary)]">Active Shared Resource Locks</div>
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
            Engineering Quota Guardrails
          </div>
          <Badge variant="attested">
            <ShieldCheck className="h-3 w-3" />
            Engineering Capacity Only
          </Badge>
        </div>

        {policies.length === 0 ? (
          <p className="text-[12.5px] text-[var(--text-muted)]">
            Using Control Plane default engineering concurrency guardrails.
          </p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {policies.map((pol, idx) => (
              <div
                key={pol.id ?? idx}
                className="rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-recessed)] p-3.5 text-[12.5px] space-y-1.5"
              >
                <div className="font-semibold text-[var(--text-primary)]">
                  Scope: <span className="font-mono-tabular">{pol.scope ?? 'org-default'}</span>
                </div>
                <div className="grid grid-cols-2 gap-2 font-mono-tabular text-[12px] text-[var(--text-secondary)]">
                  <div>max_concurrent_runs: {pol.maxConcurrentRuns ?? '—'}</div>
                  <div>max_concurrent_tasks: {pol.maxConcurrentTasks ?? '—'}</div>
                  <div>max_rework_loops: {pol.maxReworkLoops ?? '—'}</div>
                  <div>sandbox_timeout_sec: {pol.sandboxTimeoutSec ?? '—'}</div>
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
          Active Resource Locks
        </div>
        {locks.length === 0 ? (
          <EmptyState
            icon={Lock}
            title="No shared resource locks held"
            description="Independent runs targeting the same base branch execute in parallel on isolated candidate refs without holding global locks."
          />
        ) : (
          <div className="surface-card overflow-hidden">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[var(--border-subtle)] bg-[var(--surface-recessed)]/60 text-[11px] font-semibold uppercase tracking-[0.04em] text-[var(--text-muted)]">
                  <th className="py-2.5 px-4">Lock Key</th>
                  <th className="py-2.5 px-3">Owner Run</th>
                  <th className="py-2.5 px-3">Lease Epoch</th>
                  <th className="py-2.5 px-4 text-right">Lease Until</th>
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
