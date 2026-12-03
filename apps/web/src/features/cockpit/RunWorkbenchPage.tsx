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
import { Input } from '../../components/ui/Input';
import { Modal } from '../../components/ui/Modal';
import { useToast } from '../../components/ui/Toast';
import { extractInvestigationSummary, formatRunKindBadge } from '../../issue-pipeline';
import { useAuth } from '../../lib/auth';
import { cn } from '../../lib/cn';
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
  const { pushToast } = useToast();

  const parsedGen = generation ? Number(generation) : undefined;
  const [activeTab, setActiveTab] = useState<WorkbenchTab>('diff');
  const [rebaseOpen, setRebaseOpen] = useState(false);
  const [rebaseBaseSha, setRebaseBaseSha] = useState('');
  const [submittingDecision, setSubmittingDecision] = useState<'approve' | 'reject' | null>(null);
  const [submittingRebase, setSubmittingRebase] = useState(false);

  const evidenceQuery = useQuery({
    queryKey: ['evidence', runId, parsedGen],
    queryFn: () => api.getRunEvidence(runId!, Number.isFinite(parsedGen) ? parsedGen : undefined),
    enabled: Boolean(runId),
  });
  const historicalLogsQuery = useQuery({
    queryKey: ['run-logs', runId],
    queryFn: () => api.getRunLogs(runId!),
    enabled: Boolean(runId),
  });

  const evidenceView = evidenceQuery.data;
  const liveLogs = runId ? getLiveRunLogs(runId) : [];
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
      label: 'Tests added or updated',
      value: auditorView.antiLazinessChecks?.testsAddedOrUpdated,
    },
    {
      label: 'No fail-open risks found',
      value: auditorView.antiLazinessChecks?.failOpenRisksFound,
      inverted: true,
    },
    {
      label: 'Invariants preserved',
      value: auditorView.antiLazinessChecks?.invariantsPreserved,
    },
  ];

  async function handleDecision(approve: boolean): Promise<void> {
    if (!evidenceView) return;
    if (!evidenceView.run.headSha || !evidenceView.run.diffSha) {
      pushToast('err', 'Fail-Closed: head_sha and diff_sha must both be present before decision.');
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
        approve
          ? `Approved g${evidenceView.run.generation} and triggered exact-SHA PR/MR publication.`
          : `Rejected g${evidenceView.run.generation}.`,
      );
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : 'Decision failed.');
    } finally {
      setSubmittingDecision(null);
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
      pushToast('ok', `Triggered g${evidenceView.run.generation + 1} rebase. Prior approvals invalidated.`);
      navigate(`/runs/${evidenceView.run.id}/g/${evidenceView.run.generation + 1}`);
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : 'Rebase failed.');
    } finally {
      setSubmittingRebase(false);
    }
  }

  if (evidenceQuery.isLoading) {
    return (
      <div className="p-6 max-w-[1440px] mx-auto">
        <div className="surface-card p-8 text-center text-[13px] text-[var(--text-muted)]">
          Loading SHA-bound evidence and cryptographic seal...
        </div>
      </div>
    );
  }

  if (evidenceQuery.isError || !evidenceView) {
    return (
      <div className="p-6 max-w-[1440px] mx-auto space-y-4">
        <Button variant="ghost" size="sm" onClick={() => navigate('/fleet')}>
          <ArrowLeft className="h-3.5 w-3.5" /> Back to Fleet Tower
        </Button>
        <div className="surface-card p-6 border-[var(--status-danger-border)] text-[var(--status-danger-fg)] text-[13px]">
          Unable to load run evidence: {evidenceQuery.error instanceof Error ? evidenceQuery.error.message : 'Not found'}
        </div>
      </div>
    );
  }

  const { run } = evidenceView;
  const runKind = formatRunKindBadge(run.runKind);
  const hasAttestation = Boolean(evidenceView.evidence.find((e) => e.kind === 'attestation')?.envelope);
  const isStale = evidenceView.pullRequest?.state === 'stale';
  const isSelfInitiator = Boolean(
    auth?.authMode === 'oidc' && run.initiatedBy && auth.subject && run.initiatedBy === auth.subject,
  );
  const canApprove =
    run.state === 'awaiting_review' &&
    Boolean(run.headSha) &&
    Boolean(run.diffSha) &&
    !isStale &&
    !isSelfInitiator;

  const tabs: Array<{ id: WorkbenchTab; label: string; count?: number }> = [
    { id: 'diff', label: 'Unified Diff', count: evidenceView.parsedDiff.length },
    { id: 'logs', label: 'Live Sandbox', count: sandboxLogs.length || undefined },
    { id: 'gates', label: 'Verification Gates', count: verificationRecords.length },
    { id: 'audit', label: 'Audit Trail', count: evidenceView.auditEvents.length },
  ];

  return (
    <div className="p-6 max-w-[1520px] mx-auto space-y-5">
      {/* Top Bar: Back + Run Identity + Generation + Actions */}
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div className="space-y-1.5 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <Button variant="ghost" size="xs" onClick={() => navigate('/fleet')}>
              <ArrowLeft className="h-3.5 w-3.5" />
              Fleet
            </Button>
            <h1 className="text-[19px] font-semibold font-mono-tabular tracking-[-0.02em] text-[var(--text-primary)] truncate">
              {run.specChangeKey}
            </h1>
            <Badge variant={runKind === 'SPEC' ? 'attested' : 'info'}>{runKind}</Badge>
            <GenerationBadge generation={run.generation} stale={isStale} />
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
              {run.state.toUpperCase()}
            </Badge>
          </div>
          <div className="flex items-center gap-2 flex-wrap text-[12px] text-[var(--text-secondary)]">
            <ShaPill label="BASE" sha={run.baseSha} length={10} />
            <ShaPill label="HEAD" sha={run.headSha} length={10} />
            <ShaPill label="DIFF" sha={run.diffSha} length={12} />
            {evidenceView.pullRequest?.url && (
              <a
                href={evidenceView.pullRequest.url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-[var(--status-info-fg)] hover:underline font-mono-tabular"
              >
                PR/MR #{evidenceView.pullRequest.externalId}
                <ExternalLink className="h-3 w-3" />
              </a>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap shrink-0">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              setRebaseBaseSha(run.baseSha);
              setRebaseOpen(true);
            }}
          >
            <GitBranch className="h-3.5 w-3.5" />
            Rebase (g+1)
          </Button>
          <Button
            variant="danger"
            size="sm"
            disabled={run.state !== 'awaiting_review'}
            loading={submittingDecision === 'reject'}
            onClick={() => void handleDecision(false)}
          >
            <XCircle className="h-3.5 w-3.5" />
            Reject
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={!canApprove}
            loading={submittingDecision === 'approve'}
            title={
              isSelfInitiator
                ? 'Segregation of Duties: initiator cannot self-approve'
                : !canApprove
                  ? 'Fail-Closed: requires awaiting_review with valid HEAD_SHA and DIFF_SHA'
                  : 'Approve exact SHA and publish PR/MR'
            }
            onClick={() => void handleDecision(true)}
          >
            <CheckCircle2 className="h-3.5 w-3.5" />
            Approve &amp; Publish PR/MR
          </Button>
        </div>
      </div>

      {/* Stale Generation Warning Banner */}
      {isStale && (
        <div className="flex items-center gap-2.5 rounded-[var(--radius-md)] border border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] px-4 py-2.5 text-[12.5px] text-[var(--status-danger-fg)]">
          <ShieldAlert className="h-4 w-4 shrink-0" />
          <span>
            This generation (g{run.generation}) has been superseded and marked <strong>STALE</strong>. All prior
            approvals and evidence are invalidated under fail-closed policy.
          </span>
        </div>
      )}

      {/* Declarative Read-Only SOP Node Track */}
      <div className="surface-card p-3.5">
        <div className="text-[11px] font-semibold uppercase tracking-[0.04em] text-[var(--text-muted)] mb-2">
          SOP Execution Pipeline (Read-Only Declarative State Machine)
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
            <UnifiedDiffViewer files={evidenceView.parsedDiff} diffSha={run.diffSha} />
          )}

          {activeTab === 'logs' && <SandboxStageStream logs={sandboxLogs} runState={run.state} />}

          {activeTab === 'gates' && (
            <div className="space-y-4">
              <div className="surface-card p-4 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--text-primary)]">
                    <ListChecks className="h-4 w-4 text-[var(--accent-primary-text)]" />
                    Independent Spec Auditor Checklist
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
                    {criteriaPassCount}/{auditorView.criteriaVerdicts.length} passed
                  </Badge>
                </div>
                {auditorView.criteriaVerdicts.length === 0 ? (
                  <p className="text-[12px] text-[var(--text-muted)]">
                    No independent acceptance-criteria verdicts recorded for this generation.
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
                            {verdict.status.toUpperCase()}
                          </Badge>
                          <div className="min-w-0 flex-1">
                            <div className="text-[12.5px] text-[var(--text-primary)]">{verdict.criterion}</div>
                            {verdict.evidence ? (
                              <code className="mt-1 block font-mono-tabular text-[11px] text-[var(--text-secondary)]">
                                {verdict.evidence}
                              </code>
                            ) : (
                              <div className="mt-1 text-[11px] text-[var(--text-muted)]">
                                No file:line evidence recorded.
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
                    Anti-Laziness Gate Violations
                  </div>
                  <Badge variant={auditorView.antiLazinessViolations.length > 0 ? 'danger' : 'success'}>
                    {auditorView.antiLazinessViolations.length} violation
                    {auditorView.antiLazinessViolations.length === 1 ? '' : 's'}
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
                          {passed === null ? 'NOT RECORDED' : passed ? 'PASS' : 'FAIL'}
                        </Badge>
                      </div>
                    );
                  })}
                </div>

                {auditorView.antiLazinessViolations.length === 0 ? (
                  <p className="text-[12px] text-[var(--text-muted)]">
                    No deterministic anti-laziness violations recorded for this generation.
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
                  No deterministic verification gate logs recorded yet.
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
                            exit={String(exitCode ?? '?')}
                          </Badge>
                        </div>
                        <ShaPill label="OBJ" sha={verificationRecord.objectSha} length={10} />
                      </summary>
                      <pre className="border-t border-[var(--border-subtle)] bg-[var(--surface-recessed)] p-3.5 text-[12px] font-mono-tabular overflow-x-auto leading-relaxed text-[var(--text-secondary)]">
                        {stripAnsiCodes(String(verificationRecord.payload?.logs ?? 'No stdout captured'))}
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
                  No immutable audit events recorded yet.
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
                        <span className="text-[var(--text-muted)] truncate">by {ev.actorSubject}</span>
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
              <strong>Segregation of Duties (SoD):</strong> You initiated this run ({run.initiatedBy}). Another
              approver must review and publish.
            </div>
          )}

          {investigationSummary && <InvestigationCard summary={investigationSummary} />}

          {/* Cross-Model Adversarial Review */}
          <div className="surface-card p-4 space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--text-primary)]">
                <ShieldCheck className="h-4 w-4 text-[var(--accent-primary-text)]" />
                Cross-Model Adversarial Review
              </div>
              <Badge variant={reviewRecords.length > 0 ? 'info' : 'neutral'}>
                {reviewRecords.length} report{reviewRecords.length === 1 ? '' : 's'}
              </Badge>
            </div>
            {reviewRecords.length === 0 ? (
              <p className="text-[12px] text-[var(--text-muted)]">
                No adversarial review findings recorded for this generation.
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
                          {blocked ? 'BLOCKED' : 'APPROVED'}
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
              Note: Cryptographic attestation will be verified server-side on approval before publication.
            </p>
          )}
        </div>
      </div>

      {/* Rebase Confirmation Modal */}
      <Modal
        open={rebaseOpen}
        onOpenChange={setRebaseOpen}
        title={`Trigger Rebase (g${run.generation} → g${run.generation + 1})`}
        description="Rebasing creates a new immutable generation branch, invalidates all existing approvals, and marks any prior open PR/MR as STALE."
        size="sm"
      >
        <form onSubmit={(e) => void handleRebase(e)} className="space-y-4">
          <div>
            <label className="block text-[12px] text-[var(--text-secondary)] mb-1.5">
              Target Base Commit SHA (40 or 64 hex chars)
            </label>
            <Input
              className="font-mono-tabular"
              value={rebaseBaseSha}
              onChange={(e) => setRebaseBaseSha(e.target.value)}
              placeholder="40-char commit SHA"
              required
            />
          </div>
          <div className="flex items-center justify-end gap-2">
            <Button variant="secondary" onClick={() => setRebaseOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={submittingRebase}>
              Confirm g{run.generation + 1} Rebase
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
