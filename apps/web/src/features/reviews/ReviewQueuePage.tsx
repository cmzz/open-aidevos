import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2,
  CheckSquare,
  ExternalLink,
  FileText,
  XCircle,
} from 'lucide-react';
import { AttestationSeal } from '../../components/domain/AttestationSeal';
import { GenerationBadge } from '../../components/domain/GenerationBadge';
import { SopPipelineTrack } from '../../components/domain/SopPipelineTrack';
import { UnifiedDiffViewer } from '../../components/domain/UnifiedDiffViewer';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Drawer } from '../../components/ui/Drawer';
import { EmptyState } from '../../components/ui/EmptyState';
import { useToast } from '../../components/ui/Toast';
import { formatRunKindBadge } from '../../issue-pipeline';
import { cn } from '../../lib/cn';
import { useI18n } from '../../lib/i18n';
import { useWorkspace } from '../../lib/workspace';
import { stripAnsiCodes } from '../../log-format';

export function ReviewQueuePage(): React.ReactElement {
  const { api, runs } = useWorkspace();
  const { formatEnum, isZh, t } = useI18n();
  const { pushToast } = useToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const awaitingRuns = runs.filter((r) => r.state === 'awaiting_review');
  const [selectedRunId, setSelectedRunId] = useState<string | null>(awaitingRuns[0]?.id ?? null);
  const [artifactDrawerOpen, setArtifactDrawerOpen] = useState(false);
  const [deciding, setDeciding] = useState<'approve' | 'reject' | null>(null);

  useEffect(() => {
    if (awaitingRuns.length === 0) {
      setSelectedRunId(null);
    } else if (!selectedRunId || !awaitingRuns.some((r) => r.id === selectedRunId)) {
      setSelectedRunId(awaitingRuns[0]!.id);
    }
  }, [awaitingRuns, selectedRunId]);

  const evidenceQuery = useQuery({
    queryKey: ['evidence', selectedRunId],
    queryFn: () => api.getRunEvidence(selectedRunId!),
    enabled: Boolean(selectedRunId),
  });

  const evidenceView = evidenceQuery.data;

  async function handleDecision(approve: boolean): Promise<void> {
    if (!evidenceView || !evidenceView.run.headSha || !evidenceView.run.diffSha) {
      pushToast('err', t('errors.publicationBlocked'));
      return;
    }
    setDeciding(approve ? 'approve' : 'reject');
    try {
      await api.decideRun(evidenceView.run.id, approve, {
        expectedGeneration: evidenceView.run.generation,
        expectedHeadSha: evidenceView.run.headSha,
        expectedDiffSha: evidenceView.run.diffSha,
        ...(approve ? { publishNow: true } : {}),
      });
      await queryClient.invalidateQueries({ queryKey: ['runs'] });
      pushToast(
        'ok',
        approve
          ? `Approved ${evidenceView.run.specChangeKey} (g${evidenceView.run.generation}) and queued PR/MR publish.`
          : `Rejected ${evidenceView.run.specChangeKey} (g${evidenceView.run.generation}).`,
      );
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : t('errors.generic'));
    } finally {
      setDeciding(null);
    }
  }

  if (awaitingRuns.length === 0) {
    return (
      <div className="p-6 max-w-[1200px] mx-auto">
        <EmptyState
          icon={CheckSquare}
          title={t('runs.reviewEmpty.title')}
          description={t('runs.reviewEmpty.description')}
          action={
            <Button variant="secondary" size="sm" onClick={() => navigate('/runs')}>
              {t('runs.executionHall')}
            </Button>
          }
        />
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0">
      {/* Left Queue Pane */}
      <aside className="w-[310px] shrink-0 border-r border-[var(--border-subtle)] bg-[var(--surface-sidebar)]/50 overflow-y-auto p-3 space-y-2">
        <div className="px-2 py-1 flex items-center justify-between">
          <span
            className={`text-[12px] font-semibold text-[var(--text-muted)] ${isZh ? '' : 'uppercase tracking-[0.05em]'}`}
          >
            {t('runs.reviewQueue')}
          </span>
          <Badge variant="warning">{awaitingRuns.length}</Badge>
        </div>
        {awaitingRuns.map((run) => {
          const active = run.id === selectedRunId;
          return (
            <button
              key={run.id}
              type="button"
              onClick={() => setSelectedRunId(run.id)}
              className={cn(
                'w-full rounded-[var(--radius-md)] border p-3 text-left cursor-pointer transition-colors',
                active
                  ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-muted)]'
                  : 'border-[var(--border-subtle)] bg-[var(--surface-elevated)] hover:bg-[var(--surface-hover)]',
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono-tabular text-[12.5px] font-semibold text-[var(--text-primary)] truncate">
                  {run.specChangeKey}
                </span>
                <GenerationBadge generation={run.generation} />
              </div>
              <div className="mt-1.5 flex items-center gap-1.5">
                <Badge variant={formatRunKindBadge(run.runKind) === 'SPEC' ? 'attested' : 'info'}>
                  {formatRunKindBadge(run.runKind) === 'SPEC'
                    ? t('runs.specBadge')
                    : t('runs.implBadge')}
                </Badge>
                <Badge variant="warning">{formatEnum('runState', run.state)}</Badge>
                <span className="font-mono-tabular text-[12px] text-[var(--text-muted)] truncate">
                  {run.headSha?.slice(0, 10) ?? t('common.pending')}
                </span>
              </div>
            </button>
          );
        })}
      </aside>

      {/* Right Detail & Sticky Decision Footer */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {evidenceQuery.isLoading || !evidenceView ? (
            <div className="text-[13px] text-[var(--text-muted)]">{t('common.loading')}</div>
          ) : (
            <>
              <div className="flex items-start justify-between gap-3 flex-wrap">
                <div>
                  <h1 className="text-[18px] font-semibold font-mono-tabular text-[var(--text-primary)]">
                    {evidenceView.run.specChangeKey}
                  </h1>
                  <p className="text-[12px] text-[var(--text-secondary)] mt-0.5">
                    {t('workbench.manualReview')}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Button variant="secondary" size="sm" onClick={() => setArtifactDrawerOpen(true)}>
                    <FileText className="h-3.5 w-3.5" />
                    {t('runs.artifacts')}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => navigate(`/runs/${evidenceView.run.id}/g/${evidenceView.run.generation}`)}
                  >
                    {t('workbench.title')}
                    <ExternalLink className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>

              <AttestationSeal evidenceView={evidenceView} />

              <div className="surface-card p-3.5">
                <SopPipelineTrack tasks={evidenceView.tasks} />
              </div>

              <UnifiedDiffViewer
                files={evidenceView.parsedDiff}
                diffSha={evidenceView.run.diffSha}
              />
            </>
          )}
        </div>

        {/* Sticky Decision Footer */}
        {evidenceView && (
          <div className="shrink-0 border-t border-[var(--border-default)] bg-[var(--surface-sidebar)] px-6 py-3 flex items-center justify-between gap-3">
            <div className="text-[12px] text-[var(--text-secondary)] font-mono-tabular truncate">
              {t('common.generation')}: {t('runs.generationLabel', { generation: evidenceView.run.generation })} ·{' '}
              {t('common.headSha')} {evidenceView.run.headSha?.slice(0, 10) ?? '—'} · {t('common.diffSha')}{' '}
              {evidenceView.run.diffSha?.slice(0, 12) ?? '—'}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <Button
                variant="danger"
                size="sm"
                loading={deciding === 'reject'}
                onClick={() => void handleDecision(false)}
              >
                <XCircle className="h-3.5 w-3.5" />
                {t('issues.action.returnForRevision')}
              </Button>
              <Button
                variant="primary"
                size="sm"
                disabled={!evidenceView.run.headSha || !evidenceView.run.diffSha}
                loading={deciding === 'approve'}
                onClick={() => void handleDecision(true)}
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                {t('runs.approveAndPublish')}
              </Button>
            </div>
          </div>
        )}
      </div>

      {/* Artifact & Audit Slide-over Drawer */}
      <Drawer
        open={artifactDrawerOpen}
        onOpenChange={setArtifactDrawerOpen}
        title={t('runs.artifacts')}
        subtitle={evidenceView?.run.specChangeKey}
        width="lg"
      >
        {evidenceView && (
          <div className="space-y-5">
            <div>
              <h3
                className={`mb-2 text-[12px] font-semibold text-[var(--text-muted)] ${isZh ? '' : 'uppercase tracking-[0.04em]'}`}
              >
                {t('runs.verification')}
              </h3>
              <div className="space-y-2">
                {evidenceView.evidence
                  .filter((e) => e.kind === 'verification')
                  .map((v) => (
                    <details
                      key={v.id}
                      className="rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-recessed)] overflow-hidden"
                    >
                      <summary className="px-3 py-2 text-[12px] font-mono-tabular cursor-pointer">
                        {t('runs.evidenceSlot')}: {v.slot} · exit={String(v.payload?.exitCode ?? '?')}
                      </summary>
                      <pre className="p-3 border-t border-[var(--border-subtle)] text-[11.5px] font-mono-tabular overflow-x-auto text-[var(--text-secondary)]">
                        {stripAnsiCodes(String(v.payload?.logs ?? t('common.none')))}
                      </pre>
                    </details>
                  ))}
              </div>
            </div>

            <div>
              <h3
                className={`mb-2 text-[12px] font-semibold text-[var(--text-muted)] ${isZh ? '' : 'uppercase tracking-[0.04em]'}`}
              >
                {t('runs.auditTrail')} ({evidenceView.auditEvents.length})
              </h3>
              <div className="space-y-1.5">
                {evidenceView.auditEvents.map((ev) => (
                  <div
                    key={ev.id}
                    className="flex items-center justify-between rounded-[var(--radius-xs)] border border-[var(--border-subtle)] bg-[var(--surface-recessed)] px-3 py-2 text-[12px]"
                  >
                    <div>
                      <code className="font-mono-tabular text-[var(--text-primary)]">{ev.eventType}</code>{' '}
                    <span className="text-[var(--text-muted)]">
                      {t('common.createdBy')} {ev.actorSubject}
                    </span>
                    </div>
                    <span className="font-mono-tabular text-[12px] text-[var(--text-muted)]">
                      {new Date(ev.createdAt).toLocaleTimeString()}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </Drawer>
    </div>
  );
}
