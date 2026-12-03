import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, ExternalLink, FileText, MessageSquareText, Send, XCircle } from 'lucide-react';
import { UnifiedDiffViewer } from '../../components/domain/UnifiedDiffViewer';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { EmptyState } from '../../components/ui/EmptyState';
import { Textarea } from '../../components/ui/Input';
import { Modal } from '../../components/ui/Modal';
import { useToast } from '../../components/ui/Toast';
import { formatRunKindBadge } from '../../issue-pipeline';
import { useI18n } from '../../lib/i18n';
import type { IssueIntake, RunSummary } from '../../lib/types';
import { useWorkspace } from '../../lib/workspace';

type InboxTab = 'clarifications' | 'draftSpecs' | 'codeReviews';

export interface ActionInboxPartitions {
  clarifications: IssueIntake[];
  draftSpecIntakes: IssueIntake[];
  draftSpecRuns: RunSummary[];
  codeReviewRuns: RunSummary[];
}

export function partitionActionInbox(input: {
  issueIntakes: readonly IssueIntake[];
  runs: readonly RunSummary[];
}): ActionInboxPartitions {
  return {
    clarifications: input.issueIntakes.filter((intake) => intake.phase === 'awaiting_clarification'),
    draftSpecIntakes: input.issueIntakes.filter((intake) => intake.phase === 'spec_pr_open'),
    draftSpecRuns: input.runs.filter(
      (run) => run.state === 'awaiting_review' && formatRunKindBadge(run.runKind) === 'SPEC',
    ),
    codeReviewRuns: input.runs.filter(
      (run) => run.state === 'awaiting_review' && formatRunKindBadge(run.runKind) !== 'SPEC',
    ),
  };
}

export const partitionInboxItems = partitionActionInbox;

export function ReviewQueuePage(): React.ReactElement {
  const { api, activeProjectId, runs } = useWorkspace();
  const { formatEnum, t } = useI18n();
  const { pushToast } = useToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [activeTab, setActiveTab] = useState<InboxTab>('clarifications');
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [clarificationDrafts, setClarificationDrafts] = useState<Record<string, string>>({});
  const [revisionDrafts, setRevisionDrafts] = useState<Record<string, string>>({});
  const [requestChangesOpen, setRequestChangesOpen] = useState(false);
  const [requestSummary, setRequestSummary] = useState('');
  const [submittingKey, setSubmittingKey] = useState<string | null>(null);

  const intakesQuery = useQuery({
    queryKey: ['issue-intakes', activeProjectId],
    queryFn: () => api.listIssueIntakes(activeProjectId!),
    enabled: Boolean(activeProjectId),
  });
  const partitions = useMemo(
    () => partitionActionInbox({ issueIntakes: intakesQuery.data ?? [], runs }),
    [intakesQuery.data, runs],
  );
  const codeRuns = partitions.codeReviewRuns;
  const selectedRun =
    codeRuns.find((run) => run.id === selectedRunId) ??
    partitions.draftSpecRuns.find((run) => run.id === selectedRunId);
  const evidenceQuery = useQuery({
    queryKey: ['evidence', selectedRun?.id, selectedRun?.generation],
    queryFn: () => api.getRunEvidence(selectedRun!.id, selectedRun!.generation),
    enabled: Boolean(selectedRun),
  });
  const commentsQuery = useQuery({
    queryKey: ['run-comments', selectedRun?.id, selectedRun?.generation],
    queryFn: () => api.listRunComments(selectedRun!.id, selectedRun!.generation),
    enabled: Boolean(selectedRun),
  });
  const evidenceView = evidenceQuery.data;

  useEffect(() => {
    const candidates =
      activeTab === 'codeReviews' ? partitions.codeReviewRuns : partitions.draftSpecRuns;
    if (!candidates.some((run) => run.id === selectedRunId)) {
      setSelectedRunId(candidates[0]?.id ?? null);
    }
  }, [activeTab, partitions.codeReviewRuns, partitions.draftSpecRuns, selectedRunId]);

  async function invalidateCollaboration(): Promise<void> {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['issue-intakes', activeProjectId] }),
      queryClient.invalidateQueries({ queryKey: ['runs'] }),
      queryClient.invalidateQueries({ queryKey: ['run-comments', selectedRun?.id, selectedRun?.generation] }),
    ]);
  }

  async function submitClarification(intake: IssueIntake): Promise<void> {
    if (!activeProjectId) return;
    const answer = clarificationDrafts[intake.id]?.trim();
    if (!answer) return;
    setSubmittingKey(`clarify:${intake.id}`);
    try {
      await api.clarifyIssueIntake(activeProjectId, intake.id, { answers: [{ answer }] });
      setClarificationDrafts((current) => ({ ...current, [intake.id]: '' }));
      await invalidateCollaboration();
      pushToast('ok', t('issues.clarificationSubmitted'));
    } catch (error) {
      pushToast('err', error instanceof Error ? error.message : t('errors.generic'));
    } finally {
      setSubmittingKey(null);
    }
  }

  async function submitRevision(intake: IssueIntake): Promise<void> {
    if (!activeProjectId) return;
    const feedback = revisionDrafts[intake.id]?.trim();
    if (!feedback) return;
    setSubmittingKey(`revise:${intake.id}`);
    try {
      await api.reviseSpecIntake(activeProjectId, intake.id, { feedback });
      setRevisionDrafts((current) => ({ ...current, [intake.id]: '' }));
      await invalidateCollaboration();
      pushToast('ok', t('issues.revisionSubmitted'));
    } catch (error) {
      pushToast('err', error instanceof Error ? error.message : t('errors.generic'));
    } finally {
      setSubmittingKey(null);
    }
  }

  async function addComment(input: {
    filePath: string;
    lineNumber: number;
    body: string;
  }): Promise<void> {
    if (!selectedRun) return;
    try {
      await api.addRunComment(selectedRun.id, {
        generation: selectedRun.generation,
        ...input,
      });
      await queryClient.invalidateQueries({
        queryKey: ['run-comments', selectedRun.id, selectedRun.generation],
      });
    } catch (error) {
      pushToast('err', error instanceof Error ? error.message : t('errors.generic'));
      throw error;
    }
  }

  async function approveRun(run: RunSummary): Promise<void> {
    if (!run.headSha || !run.diffSha) {
      pushToast('err', t('errors.publicationBlocked'));
      return;
    }
    setSubmittingKey(`approve:${run.id}`);
    try {
      await api.decideRun(run.id, true, {
        expectedGeneration: run.generation,
        expectedHeadSha: run.headSha,
        expectedDiffSha: run.diffSha,
        publishNow: true,
      });
      await invalidateCollaboration();
      pushToast('ok', t('runs.approveAndPublish'));
    } catch (error) {
      pushToast('err', error instanceof Error ? error.message : t('errors.generic'));
    } finally {
      setSubmittingKey(null);
    }
  }

  async function submitRequestChanges(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    if (!selectedRun?.headSha || !selectedRun.diffSha) return;
    const summary = requestSummary.trim();
    if (!summary) return;
    setSubmittingKey(`request:${selectedRun.id}`);
    try {
      await api.requestRunChanges(selectedRun.id, {
        expectedGeneration: selectedRun.generation,
        expectedHeadSha: selectedRun.headSha,
        expectedDiffSha: selectedRun.diffSha,
        summary,
        comments: (commentsQuery.data ?? []).map(({ filePath, lineNumber, body }) => ({
          filePath,
          lineNumber,
          body,
        })),
      });
      setRequestChangesOpen(false);
      setRequestSummary('');
      await invalidateCollaboration();
      pushToast('ok', t('runs.requestChanges'));
    } catch (error) {
      pushToast('err', error instanceof Error ? error.message : t('errors.generic'));
    } finally {
      setSubmittingKey(null);
    }
  }

  const tabs: Array<{ id: InboxTab; label: string; count: number }> = [
    {
      id: 'clarifications',
      label: t('inbox.tabs.clarifications'),
      count: partitions.clarifications.length,
    },
    {
      id: 'draftSpecs',
      label: t('inbox.tabs.draftSpecs'),
      count: partitions.draftSpecIntakes.length + partitions.draftSpecRuns.length,
    },
    {
      id: 'codeReviews',
      label: t('inbox.tabs.codeReviews'),
      count: partitions.codeReviewRuns.length,
    },
  ];
  const activeCount = tabs.find((tab) => tab.id === activeTab)?.count ?? 0;

  return (
    <div className="p-6 max-w-[1440px] mx-auto space-y-5">
      <div>
        <h1 className="text-[20px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
          {t('inbox.title')}
        </h1>
        <p className="mt-0.5 text-[12.5px] text-[var(--text-secondary)]">{t('inbox.subtitle')}</p>
      </div>

      <div className="inline-flex rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-recessed)] p-0.5">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setActiveTab(tab.id)}
            className={`rounded-[var(--radius-xs)] px-3 py-1.5 text-[12px] font-medium cursor-pointer ${
              activeTab === tab.id
                ? 'bg-[var(--surface-active)] text-[var(--text-primary)]'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            {tab.label} <span className="font-mono-tabular">{tab.count}</span>
          </button>
        ))}
      </div>

      {activeCount === 0 ? (
        <EmptyState
          icon={activeTab === 'clarifications' ? MessageSquareText : FileText}
          title={t('inbox.emptyTab')}
          description={t('inbox.empty.description')}
          action={
            <Button variant="secondary" size="sm" onClick={() => navigate('/runs')}>
              {t('runs.executionHall')}
            </Button>
          }
        />
      ) : (
        <div className={`grid gap-4 ${activeTab === 'codeReviews' ? 'xl:grid-cols-[320px_1fr]' : ''}`}>
          {activeTab === 'clarifications' && (
            <div className="space-y-3">
              {partitions.clarifications.map((intake) => {
                const questions = Array.isArray(intake.metadata?.clarifyingQuestions)
                  ? (intake.metadata?.clarifyingQuestions as unknown[]).map(String)
                  : [];
                return (
                  <div key={intake.id} className="surface-card p-4 space-y-3">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <div className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                          {intake.title}
                        </div>
                        <div className="mt-1 font-mono-tabular text-[11.5px] text-[var(--text-muted)]">
                          {intake.reservedChangeKey}
                        </div>
                      </div>
                      <Badge variant="warning">{t('inbox.tabs.clarifications')}</Badge>
                    </div>
                    <div className="rounded-[var(--radius-sm)] bg-[var(--surface-recessed)] p-3 text-[12px] text-[var(--text-secondary)]">
                      {questions.length > 0 ? questions.join(' · ') : t('inbox.noQuestions')}
                    </div>
                    <Textarea
                      rows={3}
                      value={clarificationDrafts[intake.id] ?? ''}
                      onChange={(event) =>
                        setClarificationDrafts((current) => ({
                          ...current,
                          [intake.id]: event.target.value,
                        }))
                      }
                      placeholder={t('inbox.answerPlaceholder')}
                    />
                    <div className="flex justify-end">
                      <Button
                        size="sm"
                        variant="primary"
                        loading={submittingKey === `clarify:${intake.id}`}
                        disabled={!clarificationDrafts[intake.id]?.trim()}
                        onClick={() => void submitClarification(intake)}
                      >
                        <Send className="h-3.5 w-3.5" />
                        {t('inbox.submitAnswer')}
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {activeTab === 'draftSpecs' && (
            <div className="space-y-3">
              {partitions.draftSpecRuns.map((run) => (
                <div key={run.id} className="surface-card p-4 flex items-center justify-between gap-3">
                  <div>
                    <div className="font-mono-tabular text-[13px] font-semibold">{run.specChangeKey}</div>
                    <div className="mt-1 text-[11.5px] text-[var(--text-muted)]">
                      {t('runs.specAuthoringRun')} · g{run.generation}
                    </div>
                  </div>
                  <Button
                    size="sm"
                    variant="primary"
                    loading={submittingKey === `approve:${run.id}`}
                    onClick={() => void approveRun(run)}
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    {t('inbox.approvePublish')}
                  </Button>
                </div>
              ))}
              {partitions.draftSpecIntakes.map((intake) => (
                <div key={intake.id} className="surface-card p-4 space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="text-[13.5px] font-semibold">{intake.title}</div>
                      <div className="mt-1 font-mono-tabular text-[11.5px] text-[var(--text-muted)]">
                        {intake.reservedChangeKey}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      {typeof intake.metadata?.specPrUrl === 'string' && (
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => window.open(intake.metadata?.specPrUrl as string, '_blank', 'noreferrer')}
                        >
                          {t('inbox.openDraft')}
                          <ExternalLink className="h-3 w-3" />
                        </Button>
                      )}
                      <Button
                        variant="primary"
                        size="sm"
                        disabled={typeof intake.metadata?.specPrUrl !== 'string'}
                        onClick={() =>
                          window.open(intake.metadata?.specPrUrl as string, '_blank', 'noreferrer')
                        }
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        {t('inbox.approvePublish')}
                      </Button>
                    </div>
                  </div>
                  <Textarea
                    rows={3}
                    value={revisionDrafts[intake.id] ?? ''}
                    onChange={(event) =>
                      setRevisionDrafts((current) => ({ ...current, [intake.id]: event.target.value }))
                    }
                    placeholder={t('inbox.revisionPlaceholder')}
                  />
                  <div className="flex justify-end">
                    <Button
                      size="sm"
                      variant="primary"
                      loading={submittingKey === `revise:${intake.id}`}
                      disabled={!revisionDrafts[intake.id]?.trim()}
                      onClick={() => void submitRevision(intake)}
                    >
                      {t('inbox.sendRevision')}
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {activeTab === 'codeReviews' && (
            <>
              <aside className="space-y-2">
                {codeRuns.map((run) => (
                  <button
                    key={run.id}
                    type="button"
                    onClick={() => setSelectedRunId(run.id)}
                    className={`w-full rounded-[var(--radius-md)] border p-3 text-left cursor-pointer ${
                      selectedRunId === run.id
                        ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-muted)]'
                        : 'border-[var(--border-subtle)] bg-[var(--surface-elevated)] hover:bg-[var(--surface-hover)]'
                    }`}
                  >
                    <div className="font-mono-tabular text-[12.5px] font-semibold">{run.specChangeKey}</div>
                    <div className="mt-1 flex items-center gap-1.5">
                      <Badge variant="info">{t('runs.implBadge')}</Badge>
                      <Badge variant="warning">g{run.generation}</Badge>
                    </div>
                  </button>
                ))}
              </aside>
              <div className="surface-card p-4 space-y-4 min-w-0">
                {evidenceView ? (
                  <>
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <div className="font-mono-tabular text-[14px] font-semibold">
                          {evidenceView.run.specChangeKey}
                        </div>
                        <div className="mt-1 text-[11.5px] text-[var(--text-muted)]">
                          {formatEnum('runState', evidenceView.run.state)}
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() =>
                            navigate(
                              `/runs/${evidenceView.run.id}/g/${evidenceView.run.generation}`,
                            )
                          }
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                          {t('workbench.title')}
                        </Button>
                        <Button
                          variant="danger"
                          size="sm"
                          onClick={() => setRequestChangesOpen(true)}
                        >
                          <XCircle className="h-3.5 w-3.5" />
                          {t('workbench.requestChanges')}
                        </Button>
                        <Button
                          variant="primary"
                          size="sm"
                          loading={submittingKey === `approve:${evidenceView.run.id}`}
                          disabled={!evidenceView.run.headSha || !evidenceView.run.diffSha}
                          onClick={() => void approveRun(evidenceView.run)}
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          {t('runs.approveAndPublish')}
                        </Button>
                      </div>
                    </div>
                    <UnifiedDiffViewer
                      files={evidenceView.parsedDiff}
                      diffSha={evidenceView.run.diffSha}
                      comments={commentsQuery.data ?? []}
                      canComment
                      onAddComment={addComment}
                    />
                  </>
                ) : (
                  <div className="py-8 text-center text-[12px] text-[var(--text-muted)]">
                    {t('common.loading')}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      )}

      <Modal
        open={requestChangesOpen}
        onOpenChange={setRequestChangesOpen}
        title={t('workbench.requestChangesTitle')}
        description={t('workbench.requestChangesDescription')}
        size="sm"
      >
        <form onSubmit={(event) => void submitRequestChanges(event)} className="space-y-4">
          <Textarea
            rows={6}
            value={requestSummary}
            onChange={(event) => setRequestSummary(event.target.value)}
            placeholder={t('workbench.reviewSummaryPlaceholder')}
            required
          />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setRequestChangesOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button
              type="submit"
              variant="danger"
              loading={submittingKey === `request:${selectedRun?.id}`}
            >
              {t('workbench.submitRequestChanges')}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
