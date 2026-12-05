import React, { useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  CheckCircle2,
  ExternalLink,
  GitBranch,
  History,
  ListChecks,
  MessageSquareText,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  XCircle,
} from 'lucide-react';
import { extractAuditorView } from '../../auditor-view';
import { AttestationSeal } from '../../components/domain/AttestationSeal';
import { GenerationBadge } from '../../components/domain/GenerationBadge';
import { InvestigationCard } from '../../components/domain/InvestigationCard';
import { SandboxStageStream } from '../../components/domain/SandboxStageStream';
import { ShaPill } from '../../components/domain/ShaPill';
import { SopPipelineTrack } from '../../components/domain/SopPipelineTrack';
import { UnifiedDiffViewer } from '../../components/domain/UnifiedDiffViewer';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Input, Textarea } from '../../components/ui/Input';
import { Modal } from '../../components/ui/Modal';
import { useToast } from '../../components/ui/Toast';
import { extractInvestigationSummary, formatRunKindBadge } from '../../issue-pipeline';
import { useAuth } from '../../lib/auth';
import { cn } from '../../lib/cn';
import { useI18n } from '../../lib/i18n';
import type { LiveLogEntry } from '../../lib/types';
import { useWorkspace } from '../../lib/workspace';
import { stripAnsiCodes } from '../../log-format';

type WorkbenchTab = 'diff' | 'logs' | 'gates' | 'audit';

export function RunWorkbenchPage(): React.ReactElement {
  const { runId, generation } = useParams<{ runId: string; generation?: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { auth } = useAuth();
  const { api, getRunLogs: getLiveRunLogs } = useWorkspace();
  const { formatEnum, t } = useI18n();
  const { pushToast } = useToast();

  const parsedGen = generation ? Number(generation) : undefined;
  const [activeTab, setActiveTab] = useState<WorkbenchTab>('diff');
  const [rebaseOpen, setRebaseOpen] = useState(false);
  const [rebaseBaseSha, setRebaseBaseSha] = useState('');
  const [submittingDecision, setSubmittingDecision] = useState<'approve' | 'reject' | null>(null);
  const [submittingControl, setSubmittingControl] = useState<
    'cancel' | 'retry' | 'reconcile-publish' | null
  >(null);
  const [submittingRebase, setSubmittingRebase] = useState(false);
  const [requestChangesOpen, setRequestChangesOpen] = useState(false);
  const [requestSummary, setRequestSummary] = useState('');
  const [submittingRequestChanges, setSubmittingRequestChanges] = useState(false);

  const evidenceQuery = useQuery({
    queryKey: ['evidence', runId, parsedGen],
    queryFn: () => api.getRunEvidence(runId!, Number.isFinite(parsedGen) ? parsedGen : undefined),
    enabled: Boolean(runId),
  });
  const evidenceView = evidenceQuery.data;
  const viewedGeneration = evidenceView?.selectedGeneration ?? evidenceView?.run.generation;
  const historicalLogsQuery = useQuery({
    queryKey: ['run-logs', runId],
    queryFn: () => api.getRunLogs(runId!),
    enabled: Boolean(runId),
  });
  const commentsQuery = useQuery({
    queryKey: ['run-comments', runId, viewedGeneration],
    queryFn: () => api.listRunComments(runId!, viewedGeneration),
    enabled: Boolean(runId && viewedGeneration),
  });
  const projectRefsQuery = useQuery({
    queryKey: ['project-refs', evidenceQuery.data?.run.projectId],
    queryFn: () => api.getProjectRefs(evidenceQuery.data!.run.projectId!),
    enabled: Boolean(evidenceQuery.data?.run.projectId),
  });

  const liveLogs = runId ? getLiveRunLogs(runId) : [];
  const isStale = evidenceView?.pullRequest?.state === 'stale';
  const isHistoricalGeneration = Boolean(
    evidenceView && viewedGeneration !== evidenceView.run.generation,
  );
  const isSelfInitiator = Boolean(
    auth?.authMode === 'oidc' &&
      evidenceView?.run.initiatedBy &&
      auth.subject &&
      evidenceView.run.initiatedBy === auth.subject,
  );
  const sandboxLogs = useMemo(() => {
    if (!runId) return [];
    const historicalLogs: LiveLogEntry[] = (historicalLogsQuery.data ?? []).map((entry) => ({
      ...entry,
      runId,
    }));
    const seen = new Set<string>();
    return [...historicalLogs, ...liveLogs]
      .filter((entry) => {
        const key = `${entry.timestamp}\0${entry.stage}\0${entry.chunk}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .sort((left, right) => left.timestamp.localeCompare(right.timestamp));
  }, [historicalLogsQuery.data, liveLogs, runId]);

  const investigationSummary = useMemo(
    () => (evidenceView ? extractInvestigationSummary(evidenceView.evidence) : null),
    [evidenceView],
  );

  const reviewRecords = useMemo(
    () => (evidenceView ? evidenceView.evidence.filter((e) => e.slot.startsWith('review-')) : []),
    [evidenceView],
  );

  const verificationRecords = useMemo(
    () =>
      evidenceView
        ? evidenceView.evidence.filter((e) => e.kind === 'verification' && !e.slot.startsWith('review-'))
        : [],
    [evidenceView],
  );

  const auditorView = useMemo(
    () => extractAuditorView(evidenceView?.evidence),
    [evidenceView],
  );
  const criteriaPassCount = auditorView.criteriaVerdicts.filter(
    (verdict) => verdict.status === 'pass',
  ).length;
  const antiLazinessCheckRows: Array<{ label: string; value: boolean | undefined; inverted?: boolean }> = [
    {
      label: t('workbench.testsAddedOrUpdated'),
      value: auditorView.antiLazinessChecks?.testsAddedOrUpdated,
    },
    {
      label: t('workbench.noFailOpenRisks'),
      value: auditorView.antiLazinessChecks?.failOpenRisksFound,
      inverted: true,
    },
    {
      label: t('workbench.invariantsPreserved'),
      value: auditorView.antiLazinessChecks?.invariantsPreserved,
    },
  ];

  async function handleDecision(approve: boolean): Promise<void> {
    if (!evidenceView) return;
    if (isStale || isHistoricalGeneration || isSelfInitiator) {
      pushToast('err', t('errors.publicationBlocked'));
      return;
    }
    if (!evidenceView.run.headSha || !evidenceView.run.diffSha) {
      pushToast('err', t('errors.publicationBlocked'));
      return;
    }
    setSubmittingDecision(approve ? 'approve' : 'reject');
    try {
      await api.decideRun(evidenceView.run.id, approve, {
        expectedGeneration: evidenceView.run.generation,
        expectedHeadSha: evidenceView.run.headSha,
        expectedDiffSha: evidenceView.run.diffSha,
        ...(approve ? { publishNow: true } : {}),
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['runs'] }),
        queryClient.invalidateQueries({ queryKey: ['evidence', evidenceView.run.id] }),
      ]);
      pushToast(
        'ok',
        approve ? t('runs.approveAndPublish') : t('workbench.reject'),
      );
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : t('errors.generic'));
    } finally {
      setSubmittingDecision(null);
    }
  }

  async function handleControl(
    action: 'cancel' | 'retry' | 'reconcile-publish',
  ): Promise<void> {
    if (!evidenceView) return;
    setSubmittingControl(action);
    try {
      await api.controlRun(evidenceView.run.id, action);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['runs'] }),
        queryClient.invalidateQueries({ queryKey: ['evidence', evidenceView.run.id] }),
      ]);
      pushToast(
        'ok',
        action === 'cancel'
          ? t('workbench.cancelRun')
          : action === 'retry'
            ? t('workbench.retryRun')
            : t('workbench.reconcilePublish'),
      );
    } catch (error) {
      pushToast('err', error instanceof Error ? error.message : t('errors.generic'));
    } finally {
      setSubmittingControl(null);
    }
  }

  async function handleRebase(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    if (!evidenceView) return;
    setSubmittingRebase(true);
    try {
      await api.rebaseRun(evidenceView.run.id, rebaseBaseSha.trim());
      setRebaseOpen(false);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['runs'] }),
        queryClient.invalidateQueries({ queryKey: ['evidence', evidenceView.run.id] }),
      ]);
      pushToast('ok', t('workbench.confirmRebase', { generation: evidenceView.run.generation + 1 }));
      navigate(`/runs/${evidenceView.run.id}/g/${evidenceView.run.generation + 1}`);
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : t('errors.generic'));
    } finally {
      setSubmittingRebase(false);
    }
  }

  async function addRunComment(input: {
    filePath: string;
    lineNumber: number;
    body: string;
  }): Promise<void> {
    if (!runId || !evidenceView || isHistoricalGeneration) {
      if (isHistoricalGeneration) pushToast('err', t('errors.publicationBlocked'));
      return;
    }
    try {
      await api.addRunComment(runId, {
        generation: viewedGeneration ?? evidenceView.run.generation,
        ...input,
      });
      await queryClient.invalidateQueries({
        queryKey: ['run-comments', runId, viewedGeneration],
      });
    } catch (error) {
      pushToast('err', error instanceof Error ? error.message : t('errors.generic'));
      throw error;
    }
  }

  async function handleRequestChanges(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    if (!evidenceView?.run.headSha || !evidenceView.run.diffSha || isHistoricalGeneration) {
      if (isHistoricalGeneration) pushToast('err', t('errors.publicationBlocked'));
      return;
    }
    const summary = requestSummary.trim();
    if (!summary) return;
    setSubmittingRequestChanges(true);
    try {
      await api.requestRunChanges(evidenceView.run.id, {
        expectedGeneration: evidenceView.run.generation,
        expectedHeadSha: evidenceView.run.headSha,
        expectedDiffSha: evidenceView.run.diffSha,
        summary,
        comments: (commentsQuery.data ?? []).map(({ filePath, lineNumber, body }) => ({
          filePath,
          lineNumber,
          body,
        })),
      });
      setRequestChangesOpen(false);
      setRequestSummary('');
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['runs'] }),
        queryClient.invalidateQueries({ queryKey: ['evidence', evidenceView.run.id] }),
      ]);
      pushToast('ok', t('runs.requestChanges'));
      navigate(`/runs/${evidenceView.run.id}/g/${evidenceView.run.generation + 1}`);
    } catch (error) {
      pushToast('err', error instanceof Error ? error.message : t('errors.generic'));
    } finally {
      setSubmittingRequestChanges(false);
    }
  }

  function applyLatestBranchHead(): void {
    const refs = projectRefsQuery.data;
    const latestHead =
      refs?.headSha ??
      refs?.refs
        .map((ref) => (typeof ref === 'string' ? { name: ref, sha: '' } : ref))
        .find((ref) => ref.name === `refs/heads/${refs?.defaultBranch}`)?.sha;
    if (latestHead) {
      setRebaseBaseSha(latestHead);
      pushToast('ok', t('workbench.rebaseToHead'));
    }
  }

  if (evidenceQuery.isLoading) {
    return (
      <div className="p-6 max-w-[1440px] mx-auto">
        <div className="surface-card p-8 text-center text-[13px] text-[var(--text-muted)]">
          {t('common.loading')}
        </div>
      </div>
    );
  }

  if (evidenceQuery.isError || !evidenceView) {
    return (
      <div className="p-6 max-w-[1440px] mx-auto space-y-4">
        <Button variant="ghost" size="sm" onClick={() => navigate('/runs')}>
          <ArrowLeft className="h-3.5 w-3.5" /> {t('workbench.backToRuns')}
        </Button>
        <div className="surface-card p-6 border-[var(--status-danger-border)] text-[var(--status-danger-fg)] text-[13px]">
          {t('workbench.loadError', {
            message:
              evidenceQuery.error instanceof Error ? evidenceQuery.error.message : t('errors.notFound'),
          })}
        </div>
      </div>
    );
  }

  const { run } = evidenceView;
  const displayedGeneration = viewedGeneration ?? run.generation;
  const runKind = formatRunKindBadge(run.runKind);
  const hasAttestation = Boolean(evidenceView.evidence.find((e) => e.kind === 'attestation')?.envelope);
  const canApprove =
    run.state === 'awaiting_review' &&
    Boolean(run.headSha) &&
    Boolean(run.diffSha) &&
    !isStale &&
    !isHistoricalGeneration &&
    !isSelfInitiator;
  const canReject =
    run.state === 'awaiting_review' &&
    Boolean(run.headSha) &&
    Boolean(run.diffSha) &&
    !isStale &&
    !isHistoricalGeneration &&
    !isSelfInitiator;

  const tabs: Array<{ id: WorkbenchTab; label: string; count?: number }> = [
    { id: 'diff', label: t('workbench.unifiedDiff'), count: evidenceView.parsedDiff.length },
    { id: 'logs', label: t('workbench.liveSandbox'), count: sandboxLogs.length || undefined },
    { id: 'gates', label: t('workbench.verificationGates'), count: verificationRecords.length },
    { id: 'audit', label: t('workbench.auditTrail'), count: evidenceView.auditEvents.length },
  ];

  return (
    <div className="mx-auto max-w-[1360px] space-y-5 px-5 py-6">
      {/* Top Bar: Back + Run Identity + Generation + Actions */}
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div className="space-y-1.5 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <Button variant="ghost" size="xs" onClick={() => navigate('/runs')}>
              <ArrowLeft className="h-3.5 w-3.5" />
              {t('workbench.backToRuns')}
            </Button>
            <h1 className="text-[19px] font-semibold font-mono-tabular tracking-[-0.02em] text-[var(--text-primary)] truncate">
              {run.specChangeKey}
            </h1>
            <Badge variant={runKind === 'SPEC' ? 'attested' : 'info'}>
              {runKind === 'SPEC' ? t('runs.specBadge') : t('runs.implBadge')}
            </Badge>
            <GenerationBadge
              generation={displayedGeneration}
              stale={isStale || isHistoricalGeneration}
            />
            <Badge
              variant={
                run.state === 'published'
                  ? 'success'
                  : run.state === 'awaiting_review'
                    ? 'warning'
                    : run.state === 'failed' || run.state === 'cancelled'
                      ? 'danger'
                      : 'info'
              }
              dot
            >
              {formatEnum('runState', run.state)}
            </Badge>
          </div>
          <div className="flex items-center gap-2 flex-wrap text-[12px] text-[var(--text-secondary)]">
            <ShaPill label={t('runs.baseSha')} sha={run.baseSha} length={10} />
            <ShaPill label={t('common.headSha')} sha={run.headSha} length={10} />
            <ShaPill label={t('common.diffSha')} sha={run.diffSha} length={12} />
            {evidenceView.pullRequest?.url && (
              <a
                href={evidenceView.pullRequest.url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-[var(--status-info-fg)] hover:underline font-mono-tabular"
              >
                {t('runs.pullRequest')} #{evidenceView.pullRequest.externalId}
                <ExternalLink className="h-3 w-3" />
              </a>
            )}
          </div>
          <div
            className="flex items-center gap-1.5"
            aria-label={t('workbench.generationSwitcher')}
          >
            <span className="text-[10.5px] text-[var(--text-muted)]">
              {t('workbench.generationSwitcher')}
            </span>
            {(evidenceView.availableGenerations ?? [run.generation]).map((availableGeneration) => (
              <button
                key={availableGeneration}
                type="button"
                onClick={() => navigate(`/runs/${run.id}/g/${availableGeneration}`)}
                className={`rounded-[var(--radius-xs)] border px-2 py-0.5 font-mono-tabular text-[11px] cursor-pointer ${
                  availableGeneration === displayedGeneration
                    ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-muted)] text-[var(--text-primary)]'
                    : 'border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                g{availableGeneration}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap shrink-0">
          {(run.state === 'queued' || run.state === 'running') && (
            <Button
              variant="danger"
              size="sm"
              loading={submittingControl === 'cancel'}
              onClick={() => void handleControl('cancel')}
            >
              <XCircle className="h-3.5 w-3.5" />
              {t('workbench.cancelRun')}
            </Button>
          )}
          {(run.state === 'failed' || run.state === 'cancelled') && (
            <Button
              variant="secondary"
              size="sm"
              loading={submittingControl === 'retry'}
              onClick={() => void handleControl('retry')}
            >
              <RotateCcw className="h-3.5 w-3.5" />
              {t('workbench.retryRun')}
            </Button>
          )}
          {(run.state === 'publishing' || run.state === 'approved') && (
            <Button
              variant="secondary"
              size="sm"
              loading={submittingControl === 'reconcile-publish'}
              onClick={() => void handleControl('reconcile-publish')}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              {t('workbench.reconcilePublish')}
            </Button>
          )}
          {canReject && (
            <Button
              variant="danger"
              size="sm"
              loading={submittingDecision === 'reject'}
              title={t('workbench.rejectExactSha')}
              onClick={() => void handleDecision(false)}
            >
              <XCircle className="h-3.5 w-3.5" />
              {t('workbench.reject')}
            </Button>
          )}
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              setRebaseBaseSha(run.baseSha);
              setRebaseOpen(true);
            }}
          >
            <GitBranch className="h-3.5 w-3.5" />
            {t('runs.triggerRebase', {
              fromGeneration: run.generation,
              toGeneration: run.generation + 1,
            })}
          </Button>
          <Button
            variant="danger"
            size="sm"
            disabled={
              run.state !== 'awaiting_review' ||
              !run.headSha ||
              !run.diffSha ||
              isHistoricalGeneration
            }
            onClick={() => setRequestChangesOpen(true)}
          >
            <XCircle className="h-3.5 w-3.5" />
            {t('workbench.requestChanges')}
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={!canApprove}
            loading={submittingDecision === 'approve'}
            title={t('workbench.approveExactSha')}
            onClick={() => void handleDecision(true)}
          >
            <CheckCircle2 className="h-3.5 w-3.5" />
            {t('runs.approveAndPublish')}
          </Button>
        </div>
      </div>

      {isHistoricalGeneration && (
        <div className="flex items-center gap-2.5 rounded-[var(--radius-md)] border border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] px-4 py-2.5 text-[12.5px] text-[var(--status-warning-fg)]">
          <History className="h-4 w-4 shrink-0" />
          <span>
            {t('workbench.historicalGeneration', {
              viewed: displayedGeneration,
              latest: run.generation,
            })}
          </span>
        </div>
      )}

      {/* Stale Generation Warning Banner */}
      {isStale && (
        <div className="flex items-center gap-2.5 rounded-[var(--radius-md)] border border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] px-4 py-2.5 text-[12.5px] text-[var(--status-danger-fg)]">
          <ShieldAlert className="h-4 w-4 shrink-0" />
          <span>{t('runs.staleGeneration')} · g{run.generation}</span>
        </div>
      )}

      {/* Declarative Read-Only SOP Node Track */}
      <div className="surface-card p-3.5">
        <div className="text-[11px] font-semibold uppercase tracking-[0.04em] text-[var(--text-muted)] mb-2">
          {t('workbench.readOnlyCandidate')}
        </div>
        <SopPipelineTrack tasks={evidenceView.tasks} />
      </div>

      {/* 65 / 35 Evidence Cockpit Split */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* Left 65% (8 cols): Primary Evidence Stage */}
        <div className="xl:col-span-8 space-y-4 min-w-0">
          {/* Segmented Tabs */}
          <div className="flex items-center gap-1 border-b border-[var(--border-subtle)]">
            {tabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={cn(
                  'inline-flex items-center gap-1.5 px-3 py-2 text-[13px] font-medium border-b-2 -mb-px cursor-pointer transition-colors',
                  activeTab === tab.id
                    ? 'border-[var(--accent-primary)] text-[var(--text-primary)]'
                    : 'border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                )}
              >
                <span>{tab.label}</span>
                {tab.count !== undefined && (
                  <span className="rounded-full bg-[var(--surface-recessed)] border border-[var(--border-subtle)] px-1.5 py-0.2 text-[11px] font-mono-tabular text-[var(--text-muted)]">
                    {tab.count}
                  </span>
                )}
              </button>
            ))}
          </div>

          {activeTab === 'diff' && (
            <div className="space-y-3">
              {/* Traceability Pill Bar */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[var(--border-subtle)] bg-[var(--surface-card)] px-3.5 py-2 text-[12px]">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[var(--text-muted)]">
                    {t('workbench.traceabilityContract')}
                  </span>
                  <span className="rounded bg-[var(--surface-canvas)] px-1.5 py-0.5 font-mono text-[11.5px] text-[var(--text-primary)]">
                    {run.specChangeKey}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => navigate('/specs')}
                    className="text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:underline cursor-pointer"
                  >
                    {t('workbench.openSpecs')} →
                  </button>
                  <span className="text-[var(--border-default)]">·</span>
                  <button
                    type="button"
                    onClick={() => navigate('/plans')}
                    className="text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:underline cursor-pointer"
                  >
                    {t('workbench.openDeliveryPlans')} →
                  </button>
                </div>
              </div>
              <UnifiedDiffViewer
                files={evidenceView.parsedDiff}
                diffSha={run.diffSha}
                comments={commentsQuery.data ?? []}
                canComment={run.state === 'awaiting_review' && !isHistoricalGeneration}
                onAddComment={isHistoricalGeneration ? undefined : addRunComment}
              />
            </div>
          )}

          {activeTab === 'logs' && <SandboxStageStream logs={sandboxLogs} runState={run.state} />}

          {activeTab === 'gates' && (
            <div className="space-y-4">
              <div className="surface-card p-4 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--text-primary)]">
                    <ListChecks className="h-4 w-4 text-[var(--accent-primary-text)]" />
                    {t('workbench.auditSummary')}
                  </div>
                  <Badge
                    variant={
                      auditorView.criteriaVerdicts.length === 0
                        ? 'neutral'
                        : criteriaPassCount === auditorView.criteriaVerdicts.length
                          ? 'success'
                          : 'warning'
                    }
                  >
                    {t('workbench.criteriaPassed', {
                      passed: criteriaPassCount,
                      total: auditorView.criteriaVerdicts.length,
                    })}
                  </Badge>
                </div>
                {auditorView.criteriaVerdicts.length === 0 ? (
                  <p className="text-[12px] text-[var(--text-muted)]">
                    {t('workbench.noVerdicts')}
                  </p>
                ) : (
                  <div className="divide-y divide-[var(--border-subtle)]">
                    {auditorView.criteriaVerdicts.map((verdict) => (
                      <div
                        key={`${verdict.criterion}:${verdict.status}:${verdict.evidence ?? ''}`}
                        className="py-2 first:pt-0 last:pb-0"
                      >
                        <div className="flex items-start gap-2">
                          <Badge variant={verdict.status === 'pass' ? 'success' : 'danger'}>
                            {formatEnum('verdictStatus', verdict.status)}
                          </Badge>
                          <div className="min-w-0 flex-1">
                            <div className="text-[12.5px] text-[var(--text-primary)]">{verdict.criterion}</div>
                            {verdict.evidence ? (
                              <code className="mt-1 block font-mono-tabular text-[11px] text-[var(--text-secondary)]">
                                {verdict.evidence}
                              </code>
                            ) : (
                              <div className="mt-1 text-[11px] text-[var(--text-muted)]">
                                {t('common.none')}
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="surface-card p-4 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--text-primary)]">
                    <ShieldAlert className="h-4 w-4 text-[var(--status-warning-fg)]" />
                    {t('workbench.antiLazinessViolations')}
                  </div>
                  <Badge variant={auditorView.antiLazinessViolations.length > 0 ? 'danger' : 'success'}>
                    {t('workbench.violationCount', {
                      count: auditorView.antiLazinessViolations.length,
                    })}
                  </Badge>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {antiLazinessCheckRows.map((check) => {
                    const passed = check.value === undefined ? null : check.inverted ? !check.value : check.value;
                    return (
                      <div
                        key={check.label}
                        className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--surface-recessed)] px-2.5 py-2"
                      >
                        <div className="text-[11px] text-[var(--text-muted)]">{check.label}</div>
                        <Badge variant={passed === null ? 'neutral' : passed ? 'success' : 'danger'}>
                          {passed === null
                            ? t('workbench.checkUnknown')
                            : passed
                              ? t('workbench.checkPassed')
                              : t('workbench.checkFailed')}
                        </Badge>
                      </div>
                    );
                  })}
                </div>

                {auditorView.antiLazinessViolations.length === 0 ? (
                  <p className="text-[12px] text-[var(--text-muted)]">
                    {t('workbench.noViolations')}
                  </p>
                ) : (
                  <div className="space-y-2">
                    {auditorView.antiLazinessViolations.map((violation) => (
                      <div
                        key={`${violation.code}:${violation.path ?? ''}:${violation.message}`}
                        className="rounded-[var(--radius-sm)] border border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] px-2.5 py-2"
                      >
                        <div className="flex items-start gap-2">
                          <Badge variant="danger">{violation.code}</Badge>
                          <div className="min-w-0 flex-1">
                            {violation.path && (
                              <code className="block font-mono-tabular text-[11px] text-[var(--status-danger-fg)]">
                                {violation.path}
                              </code>
                            )}
                            <div className="mt-0.5 text-[11.5px] text-[var(--status-danger-fg)]">
                              {violation.message}
                            </div>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {verificationRecords.length === 0 ? (
                <div className="surface-card p-6 text-center text-[13px] text-[var(--text-muted)]">
                  {t('workbench.noVerificationLogs')}
                </div>
              ) : (
                verificationRecords.map((verificationRecord) => {
                  const exitCode = verificationRecord.payload?.exitCode;
                  const passed = exitCode === 0;
                  return (
                    <details
                      key={verificationRecord.id}
                      open={!passed}
                      className="surface-card overflow-hidden"
                    >
                      <summary className="flex items-center justify-between gap-2 px-4 py-2.5 cursor-pointer hover:bg-[var(--surface-hover)] text-[13px]">
                        <div className="flex items-center gap-2 font-mono-tabular">
                          <Terminal className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                          <span className="font-medium text-[var(--text-primary)]">{verificationRecord.slot}</span>
                          <Badge variant={passed ? 'success' : 'danger'}>
                            {t('workbench.exitCode', { code: String(exitCode ?? '?') })}
                          </Badge>
                        </div>
                        <ShaPill
                          label={t('runs.objectSha')}
                          sha={verificationRecord.objectSha}
                          length={10}
                        />
                      </summary>
                      <pre className="border-t border-[var(--border-subtle)] bg-[var(--surface-recessed)] p-3.5 text-[12px] font-mono-tabular overflow-x-auto leading-relaxed text-[var(--text-secondary)]">
                        {stripAnsiCodes(
                          String(verificationRecord.payload?.logs ?? t('workbench.noStdout')),
                        )}
                      </pre>
                    </details>
                  );
                })
              )}
            </div>
          )}

          {activeTab === 'audit' && (
            <div className="surface-card overflow-hidden">
              {evidenceView.auditEvents.length === 0 ? (
                <div className="p-6 text-center text-[13px] text-[var(--text-muted)]">
                  {t('workbench.noAuditEvents')}
                </div>
              ) : (
                <div className="divide-y divide-[var(--border-subtle)]">
                  {evidenceView.auditEvents.map((ev) => (
                    <div
                      key={ev.id}
                      className="flex items-center justify-between gap-3 px-4 py-2.5 text-[12.5px]"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <History className="h-3.5 w-3.5 text-[var(--text-muted)] shrink-0" />
                        <code className="font-mono-tabular text-[var(--text-primary)]">{ev.eventType}</code>
                        <span className="text-[var(--text-muted)] truncate">
                          {t('common.createdBy')} {ev.actorSubject}
                        </span>
                      </div>
                      <time className="font-mono-tabular text-[11.5px] text-[var(--text-muted)] shrink-0">
                        {new Date(ev.createdAt).toLocaleString()}
                      </time>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Right 35% (4 cols): Sticky Trust & Review Rail */}
        <div className="xl:col-span-4 space-y-4">
          <AttestationSeal evidenceView={evidenceView} />

          {isSelfInitiator && (
            <div className="rounded-[var(--radius-md)] border border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] p-3 text-[12px] text-[var(--status-warning-fg)]">
              <strong>{t('workbench.sodTitle')}:</strong>{' '}
              {t('workbench.sodDescription', { subject: run.initiatedBy ?? '' })}
            </div>
          )}

          {investigationSummary && <InvestigationCard summary={investigationSummary} />}

          {/* Cross-Model Adversarial Review */}
          <div className="surface-card p-4 space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--text-primary)]">
                <ShieldCheck className="h-4 w-4 text-[var(--accent-primary-text)]" />
                {t('workbench.crossModelReview')}
              </div>
              <Badge variant={reviewRecords.length > 0 ? 'info' : 'neutral'}>
                {t('workbench.crossModelReports', { count: reviewRecords.length })}
              </Badge>
            </div>
            {reviewRecords.length === 0 ? (
              <p className="text-[12px] text-[var(--text-muted)]">
                {t('workbench.noCrossModelFindings')}
              </p>
            ) : (
              <div className="space-y-2">
                {reviewRecords.map((rev) => {
                  const blocked = rev.payload?.approved === false;
                  return (
                    <details
                      key={rev.id}
                      open={blocked}
                      className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--surface-recessed)] overflow-hidden"
                    >
                      <summary className="flex items-center justify-between px-3 py-2 cursor-pointer text-[12px]">
                        <code className="font-mono-tabular text-[var(--text-primary)]">{rev.slot}</code>
                        <Badge variant={blocked ? 'danger' : 'success'}>
                          {blocked ? t('workbench.blocked') : t('workbench.approved')}
                        </Badge>
                      </summary>
                      <pre className="border-t border-[var(--border-subtle)] p-2.5 text-[11.5px] font-mono-tabular overflow-x-auto text-[var(--text-secondary)]">
                        {stripAnsiCodes(JSON.stringify(rev.payload ?? {}, null, 2))}
                      </pre>
                    </details>
                  );
                })}
              </div>
            )}
          </div>

          {!hasAttestation && run.state === 'awaiting_review' && (
            <p className="text-[11.5px] text-[var(--text-muted)] px-1">
              {t('workbench.attestationServerNote')}
            </p>
          )}
        </div>
      </div>

      {/* Rebase Confirmation Modal */}
      <Modal
        open={rebaseOpen}
        onOpenChange={setRebaseOpen}
        title={t('runs.triggerRebase', {
          fromGeneration: run.generation,
          toGeneration: run.generation + 1,
        })}
        description={t('workbench.rebaseWarning', { generation: run.generation + 1 })}
        size="sm"
      >
        <form onSubmit={(e) => void handleRebase(e)} className="space-y-4">
          <div>
            <label className="block text-[12px] text-[var(--text-secondary)] mb-1.5">
              {t('workbench.targetBaseCommit')}
            </label>
            <Input
              className="font-mono-tabular"
              value={rebaseBaseSha}
              onChange={(e) => setRebaseBaseSha(e.target.value)}
              placeholder={t('runs.commitShaPlaceholder')}
              required
            />
            <Button
              type="button"
              variant="secondary"
              size="xs"
              className="mt-2"
              loading={projectRefsQuery.isFetching}
              disabled={!projectRefsQuery.data}
              onClick={applyLatestBranchHead}
            >
              <GitBranch className="h-3 w-3" />
              {t('workbench.rebaseToHead')}
            </Button>
          </div>
          <div className="flex items-center justify-end gap-2">
            <Button variant="secondary" onClick={() => setRebaseOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" variant="primary" loading={submittingRebase}>
              {t('workbench.confirmRebase', { generation: run.generation + 1 })}
            </Button>
          </div>
        </form>
      </Modal>

      <Modal
        open={requestChangesOpen}
        onOpenChange={setRequestChangesOpen}
        title={t('workbench.requestChangesTitle')}
        description={t('workbench.requestChangesDescription')}
        size="sm"
      >
        <form onSubmit={(event) => void handleRequestChanges(event)} className="space-y-4">
          <div>
            <label className="mb-1.5 block text-[12px] text-[var(--text-secondary)]">
              {t('workbench.reviewSummary')}
            </label>
            <Textarea
              rows={7}
              value={requestSummary}
              onChange={(event) => setRequestSummary(event.target.value)}
              placeholder={t('workbench.reviewSummaryPlaceholder')}
              required
            />
          </div>
          <div className="flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
            <MessageSquareText className="h-3.5 w-3.5" />
            {t('diff.commentSummary', { count: commentsQuery.data?.length ?? 0 })}
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setRequestChangesOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" variant="danger" loading={submittingRequestChanges}>
              {t('workbench.submitRequestChanges')}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
