import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, GitFork, Layers, MessageSquareText, Play, Plus, ShieldCheck, Sparkles } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { EmptyState } from '../../components/ui/EmptyState';
import { Input, Select, Textarea } from '../../components/ui/Input';
import { Modal } from '../../components/ui/Modal';
import { useToast } from '../../components/ui/Toast';
import {
  extractDecomposedChangeKeys,
  extractSpecRevisionGeneration,
  formatIssueSourceBadge,
} from '../../issue-pipeline';
import { useI18n } from '../../lib/i18n';
import type { IssueIntake } from '../../lib/types';
import { useWorkspace } from '../../lib/workspace';

function badgeVariantForPhase(phase: string): 'info' | 'warning' | 'success' | 'neutral' {
  const p = phase.trim();
  if (p === 'investigating' || p === 'spec_authoring') return 'info';
  if (p === 'triage_queued' || p === 'awaiting_clarification' || p === 'superseding') return 'warning';
  if (p === 'spec_pr_open' || p === 'spec_merged' || p === 'impl_dispatched') return 'success';
  return 'neutral';
}

interface TriageSummary {
  classification: string;
  confidence: string;
  summary?: string;
  citations: string[];
  questions: string[];
}

function metadataRecord(value: unknown): Record<string, unknown> | null {
  let candidate = value;
  if (typeof candidate === 'string') {
    try {
      candidate = JSON.parse(candidate);
    } catch {
      return null;
    }
  }
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return null;
  return candidate as Record<string, unknown>;
}

function metadataText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function citationLabel(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  const citation = metadataRecord(value);
  if (!citation) return '';
  const path = metadataText(citation.path) || metadataText(citation.file);
  const line = typeof citation.line === 'number' && Number.isFinite(citation.line) ? citation.line : null;
  return line === null ? path : `${path}:${line}`;
}

function stringList(value: unknown, label: (item: unknown) => string = metadataText): string[] {
  if (!Array.isArray(value)) return [];
  return value.map(label).map((item) => item.trim()).filter(Boolean);
}

function readTriageSummary(value: unknown): TriageSummary | null {
  const report = metadataRecord(value);
  if (!report) return null;
  const citationValues = report.citations ?? report.codebaseCitations ?? report.groundedCitations ?? [];
  const questionValues = report.clarifyingQuestions ?? report.questions ?? [];
  const summary = metadataText(report.summary);
  return {
    classification: metadataText(report.classification) || 'unclassified',
    confidence: metadataText(report.confidence) || 'unknown',
    ...(summary ? { summary } : {}),
    citations: stringList(citationValues, citationLabel),
    questions: stringList(questionValues),
  };
}

export type AntiSlopGateStatus = 'pass' | 'fail' | 'pending';

export interface AntiSlopGateState {
  key: string;
  labelKey: `issues.gate.${'scopeLock' | 'grounding' | 'acceptanceCriteria' | 'noRawSecrets' | 'noSpecSlop' | 'specSizeBudget' | 'specCrossReview'}`;
  status: AntiSlopGateStatus;
}

export const ANTI_SLOP_GATES: Array<Pick<AntiSlopGateState, 'key' | 'labelKey'>> = [
  { key: 'scope-lock', labelKey: 'issues.gate.scopeLock' },
  { key: 'grounding', labelKey: 'issues.gate.grounding' },
  { key: 'acceptance-criteria', labelKey: 'issues.gate.acceptanceCriteria' },
  { key: 'no-raw-secrets', labelKey: 'issues.gate.noRawSecrets' },
  { key: 'no-spec-slop', labelKey: 'issues.gate.noSpecSlop' },
  { key: 'spec-size-budget', labelKey: 'issues.gate.specSizeBudget' },
  { key: 'spec-cross-review', labelKey: 'issues.gate.specCrossReview' },
];

const gateAliases: Record<string, string[]> = {
  'scope-lock': ['scope-lock', 'scope_lock', 'scopeLock', 'spec-only-diff-and-file-mode'],
  grounding: ['grounding', 'citation-and-path-grounding', 'pathGrounding'],
  'acceptance-criteria': [
    'acceptance-criteria',
    'acceptance_criteria',
    'acceptanceCriteria',
    'testable-criteria',
  ],
  'no-raw-secrets': ['no-raw-secrets', 'no_raw_secrets', 'noRawSecrets', 'secrets'],
  'no-spec-slop': [
    'no-spec-slop',
    'no_spec_slop',
    'noSpecSlop',
    'anti-parrot-and-root-cause',
    'blast-radius-and-dedup',
  ],
  'spec-size-budget': [
    'spec-size-budget',
    'spec_size_budget',
    'specSizeBudget',
    'invariant-and-command-allowlist',
  ],
  'spec-cross-review': ['spec-cross-review', 'spec_cross_review', 'specCrossReview'],
};

function normalizeGateStatus(value: unknown): AntiSlopGateStatus {
  if (value === true) return 'pass';
  if (value === false) return 'fail';
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (['pass', 'passed', 'ok', 'ready', 'true'].includes(normalized)) return 'pass';
    if (['fail', 'failed', 'blocked', 'false'].includes(normalized)) return 'fail';
  }
  if (metadataRecord(value)) {
    const record = metadataRecord(value)!;
    return normalizeGateStatus(record.status ?? record.state ?? record.passed ?? record.ok);
  }
  return 'pending';
}

export function normalizeAntiSlopGates(metadata: unknown): AntiSlopGateState[] {
  const record = metadataRecord(metadata) ?? {};
  const rawSource = record.antiSlopGates ?? record.antiSlopChecks ?? record.gates;
  const source = Array.isArray(rawSource) ? rawSource : metadataRecord(rawSource) ?? record;
  const sourceEntries = Array.isArray(source)
    ? source.map((entry, index) => [String(index), entry] as const)
    : Object.entries(source);

  return ANTI_SLOP_GATES.map((gate) => {
    const aliases = gateAliases[gate.key] ?? [gate.key];
    const entry = sourceEntries.find(([key, value]) => {
      const normalizedKey = key.trim().toLowerCase().replace(/[\s_]+/g, '-');
      return (
        aliases.some((alias) => alias.trim().toLowerCase().replace(/[\s_]+/g, '-') === normalizedKey) ||
        (metadataRecord(value) !== null &&
          aliases.includes(metadataText(metadataRecord(value)!.key) || metadataText(metadataRecord(value)!.id)))
      );
    });
    return { ...gate, status: normalizeGateStatus(entry?.[1]) };
  });
}

export function IssuesPage(): React.ReactElement {
  const { api, activeProject, activeProjectId, openSettings } = useWorkspace();
  const { formatEnum, t } = useI18n();
  const { pushToast } = useToast();
  const queryClient = useQueryClient();

  const [triggerOpen, setTriggerOpen] = useState(false);
  const [issueNumber, setIssueNumber] = useState('');
  const [actionKind, setActionKind] = useState<'triage' | 'author-spec'>('triage');
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const [decomposeOpen, setDecomposeOpen] = useState(false);
  const [decomposeTarget, setDecomposeTarget] = useState<IssueIntake | null>(null);
  const [childTitles, setChildTitles] = useState('');
  const [topicOpen, setTopicOpen] = useState(false);
  const [topicDraft, setTopicDraft] = useState({
    title: '',
    body: '',
    profile: 'bugfix' as 'bugfix' | 'feature',
    autoImplRequested: false,
  });
  const [clarificationDrafts, setClarificationDrafts] = useState<Record<string, string>>({});
  const [revisionTarget, setRevisionTarget] = useState<IssueIntake | null>(null);
  const [revisionFeedback, setRevisionFeedback] = useState('');
  const [collaborationPending, setCollaborationPending] = useState<string | null>(null);

  const intakesQuery = useQuery({
    queryKey: ['issue-intakes', activeProjectId],
    queryFn: () => api.listIssueIntakes(activeProjectId!),
    enabled: Boolean(activeProjectId),
  });

  const intakes = intakesQuery.data ?? [];

  async function runIssueAction(num: string, action: 'triage' | 'author-spec'): Promise<void> {
    if (!activeProjectId) return;
    const cleanNum = num.replace(/^#/, '').trim();
    if (!cleanNum) return;
    setPendingKey(`${cleanNum}:${action}`);
    try {
      await api.triggerIssueAction(activeProjectId, cleanNum, action);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['issue-intakes', activeProjectId] }),
        queryClient.invalidateQueries({ queryKey: ['runs'] }),
      ]);
      setTriggerOpen(false);
      setIssueNumber('');
      pushToast('ok', t('common.success'));
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : t('errors.generic'));
    } finally {
      setPendingKey(null);
    }
  }

  async function createTopic(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    if (!activeProjectId) return;
    setCollaborationPending('topic');
    try {
      await api.createTopicIntake(activeProjectId, {
        title: topicDraft.title.trim(),
        body: topicDraft.body.trim(),
        profile: topicDraft.profile,
        autoImplRequested: topicDraft.autoImplRequested,
      });
      setTopicOpen(false);
      setTopicDraft({ title: '', body: '', profile: 'bugfix', autoImplRequested: false });
      await queryClient.invalidateQueries({ queryKey: ['issue-intakes', activeProjectId] });
      pushToast('ok', t('issues.topicCreated'));
    } catch (error) {
      pushToast('err', error instanceof Error ? error.message : t('errors.generic'));
    } finally {
      setCollaborationPending(null);
    }
  }

  async function submitClarification(intake: IssueIntake): Promise<void> {
    if (!activeProjectId) return;
    const answer = clarificationDrafts[intake.id]?.trim();
    if (!answer) return;
    setCollaborationPending(`clarify:${intake.id}`);
    try {
      await api.clarifyIssueIntake(activeProjectId, intake.id, { answers: [{ answer }] });
      setClarificationDrafts((current) => ({ ...current, [intake.id]: '' }));
      await queryClient.invalidateQueries({ queryKey: ['issue-intakes', activeProjectId] });
      pushToast('ok', t('issues.clarificationSubmitted'));
    } catch (error) {
      pushToast('err', error instanceof Error ? error.message : t('errors.generic'));
    } finally {
      setCollaborationPending(null);
    }
  }

  async function submitSpecRevision(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    if (!activeProjectId || !revisionTarget) return;
    setCollaborationPending(`revise:${revisionTarget.id}`);
    try {
      await api.reviseSpecIntake(activeProjectId, revisionTarget.id, {
        feedback: revisionFeedback.trim(),
      });
      setRevisionTarget(null);
      setRevisionFeedback('');
      await queryClient.invalidateQueries({ queryKey: ['issue-intakes', activeProjectId] });
      pushToast('ok', t('issues.revisionSubmitted'));
    } catch (error) {
      pushToast('err', error instanceof Error ? error.message : t('errors.generic'));
    } finally {
      setCollaborationPending(null);
    }
  }

  async function runDecomposition(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    if (!activeProjectId || !decomposeTarget) return;
    const issueNumber = decomposeTarget.issueNumber.replace(/^#/, '').trim();
    const children = childTitles
      .split(/\r?\n/)
      .map((title) => title.trim())
      .filter(Boolean)
      .map((title) => ({ title }));

    if (children.length === 0) {
      pushToast('err', 'Enter at least one child spec title.');
      return;
    }
    if (children.length > 10) {
      pushToast('err', 'Epic decomposition supports at most 10 child specs.');
      return;
    }

    const key = `decompose:${issueNumber}`;
    setPendingKey(key);
    try {
      await api.decomposeIssueIntake(activeProjectId, decomposeTarget.id, children);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['issue-intakes', activeProjectId] }),
        queryClient.invalidateQueries({ queryKey: ['specs', activeProjectId] }),
      ]);
      setDecomposeOpen(false);
      setDecomposeTarget(null);
      setChildTitles('');
      pushToast('ok', t('issues.decompose'));
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : t('errors.generic'));
    } finally {
      setPendingKey(null);
    }
  }

  if (!activeProject) {
    return (
      <div className="p-6 max-w-[1200px] mx-auto">
        <EmptyState
          icon={Layers}
          title={t('nav.noRepositories')}
          description={t('issues.subtitle')}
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
    <div className="p-6 max-w-[1440px] mx-auto space-y-5">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-[20px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
            {t('issues.title')}
          </h1>
          <p className="text-[12.5px] text-[var(--text-secondary)] mt-0.5">
            {t('issues.subtitle')}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="secondary" size="sm" onClick={() => setTriggerOpen(true)}>
            <Sparkles className="h-3.5 w-3.5" />
            {t('issues.triggerAction')}
          </Button>
          <Button variant="primary" size="sm" onClick={() => setTopicOpen(true)}>
            <Plus className="h-3.5 w-3.5" />
            {t('issues.newTopic')}
          </Button>
        </div>
      </div>

      {intakesQuery.isLoading ? (
        <div className="surface-card p-8 text-center text-[13px] text-[var(--text-muted)]">
          {t('common.loading')}
        </div>
      ) : intakes.length === 0 ? (
        <EmptyState
          icon={Layers}
          title={t('issues.empty.title')}
          description={t('issues.empty.description')}
          action={
            <Button variant="primary" size="sm" onClick={() => setTriggerOpen(true)}>
              <Plus className="h-3.5 w-3.5" />
              {t('issues.triggerAction')}
            </Button>
          }
        />
      ) : (
        <div className="surface-card divide-y divide-[var(--border-subtle)]">
          {intakes.map((intake) => {
            const decomposed = extractDecomposedChangeKeys(intake.metadata);
            const specGen = extractSpecRevisionGeneration(intake.metadata);
            const specPrUrl = metadataText(intake.metadata?.specPrUrl);
            const triageSummary = readTriageSummary(intake.metadata?.triageReport);
            const gateStates = normalizeAntiSlopGates(intake.metadata);
            return (
              <div
                key={`${intake.issueNumber}:${intake.reservedChangeKey}`}
                className="flex items-center justify-between gap-4 px-5 py-4 flex-wrap"
              >
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-mono-tabular text-[13.5px] font-semibold text-[var(--text-primary)]">
                      #{intake.issueNumber}
                    </span>
                    <span className="text-[13.5px] font-medium text-[var(--text-primary)]">
                      {intake.title}
                    </span>
                    <Badge variant="neutral">{formatIssueSourceBadge(intake.sourceKind)}</Badge>
                    <Badge variant={badgeVariantForPhase(intake.phase)} dot>
                      {formatEnum('intakePhase', intake.phase)}
                    </Badge>
                    {intake.autoImplRequested && (
                      <Badge variant="accent">{t('issues.autoImplementation')}</Badge>
                    )}
                    {triageSummary && (
                      <Badge variant={triageSummary.confidence === 'HIGH' ? 'success' : 'warning'}>
                        {t('issues.investigation')} · {triageSummary.classification} ·{' '}
                        {triageSummary.confidence}
                      </Badge>
                    )}
                  </div>

                  <div className="flex items-center gap-2 flex-wrap text-[12px] text-[var(--text-secondary)]">
                    <code className="font-mono-tabular rounded-[var(--radius-xs)] bg-[var(--surface-recessed)] border border-[var(--border-subtle)] px-1.5 py-0.5 text-[11.5px] text-[var(--text-primary)]">
                      {intake.reservedChangeKey}
                    </code>
                    <Badge variant="info">
                      {intake.profile === 'feature'
                        ? t('issues.featureProfile')
                        : t('issues.bugProfile')}
                    </Badge>
                    {specGen !== null && (
                      <span className="font-mono-tabular text-[12px] text-[var(--text-muted)]">
                        {t('issues.nextGeneration')}: g{specGen}
                      </span>
                    )}
                    {decomposed.length > 0 && (
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-mono-tabular text-[12px] text-[var(--text-muted)]">
                          {t('issues.decompose')}
                        </span>
                        {decomposed.map((changeKey) => (
                          <Badge key={changeKey} variant="info">
                            {changeKey}
                          </Badge>
                        ))}
                      </div>
                    )}
                    {specPrUrl && (
                      <a
                        href={specPrUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-[var(--status-info-fg)] hover:underline"
                      >
                        {t('issues.viewSpec')}
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                    {intake.issueUrl && (
                      <a
                        href={intake.issueUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-[var(--status-info-fg)] hover:underline"
                      >
                        {t('issues.externalLink')}
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>

                  {triageSummary && (
                    <details className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--surface-recessed)]">
                      <summary className="flex items-center justify-between gap-2 px-2.5 py-1.5 cursor-pointer text-[12px] text-[var(--text-secondary)]">
                        <span className="font-medium text-[var(--text-primary)]">
                          {t('issues.investigation')}
                        </span>
                        <span className="font-mono-tabular">
                          {triageSummary.classification} · {triageSummary.confidence}
                        </span>
                      </summary>
                      <div className="border-t border-[var(--border-subtle)] px-2.5 py-2 space-y-2 text-[12px]">
                        <p className="text-[var(--text-secondary)]">
                          {triageSummary.summary || t('common.none')}
                        </p>
                        {triageSummary.citations.length > 0 && (
                          <div className="flex items-start gap-2">
                            <span className="text-[var(--text-muted)] shrink-0">
                              {t('issues.citations')}
                            </span>
                            <div className="flex items-center gap-1.5 flex-wrap">
                              {triageSummary.citations.map((citation) => (
                                <code
                                  key={citation}
                                  className="font-mono-tabular rounded-[var(--radius-xs)] border border-[var(--border-subtle)] px-1.5 py-0.5 text-[12px] text-[var(--text-primary)]"
                                >
                                  {citation}
                                </code>
                              ))}
                            </div>
                          </div>
                        )}
                        {triageSummary.questions.length > 0 && (
                          <div className="flex items-start gap-2">
                            <span className="text-[var(--text-muted)] shrink-0">
                              {t('issues.clarifyingQuestions')}
                            </span>
                            <span className="text-[var(--text-secondary)]">
                              {triageSummary.questions.join(' · ')}
                            </span>
                          </div>
                        )}
                      </div>
                    </details>
                  )}

                  <div className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--surface-recessed)] p-2">
                    <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-muted)]">
                      <ShieldCheck className="h-3 w-3" />
                      {t('issues.antiSlopGates')}
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {gateStates.map((gate) => (
                        <span
                          key={gate.key}
                          title={
                            gate.status === 'pass'
                              ? t('issues.gate.pass')
                              : gate.status === 'fail'
                                ? t('issues.gate.fail')
                                : t('issues.gate.pending')
                          }
                          className={`inline-flex items-center gap-1 rounded-[var(--radius-xs)] border px-1.5 py-0.5 text-[10.5px] ${
                            gate.status === 'pass'
                              ? 'border-[var(--status-success-border)] bg-[var(--status-success-bg)] text-[var(--status-success-fg)]'
                              : gate.status === 'fail'
                                ? 'border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] text-[var(--status-danger-fg)]'
                                : 'border-[var(--border-subtle)] bg-[var(--surface-elevated)] text-[var(--text-muted)]'
                          }`}
                        >
                          {t(gate.labelKey)}
                          <span aria-hidden="true">{gate.status === 'pass' ? '✓' : gate.status === 'fail' ? '×' : '·'}</span>
                        </span>
                      ))}
                    </div>
                  </div>

                  {intake.phase === 'awaiting_clarification' && (
                    <div className="rounded-[var(--radius-sm)] border border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] p-2.5">
                      <div className="mb-1.5 flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--status-warning-fg)]">
                        <MessageSquareText className="h-3.5 w-3.5" />
                        {t('inbox.answerInline')}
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
                      <div className="mt-2 flex justify-end">
                        <Button
                          size="xs"
                          variant="primary"
                          loading={collaborationPending === `clarify:${intake.id}`}
                          disabled={!clarificationDrafts[intake.id]?.trim()}
                          onClick={() => void submitClarification(intake)}
                        >
                          {t('issues.submitClarification')}
                        </Button>
                      </div>
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <Button
                    size="sm"
                    variant="secondary"
                    loading={pendingKey === `${intake.issueNumber}:triage`}
                    disabled={pendingKey !== null}
                    onClick={() => void runIssueAction(intake.issueNumber, 'triage')}
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    {t('issues.action.triggerTriage')}
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    loading={pendingKey === `decompose:${intake.issueNumber}`}
                    disabled={pendingKey !== null}
                    onClick={() => {
                      setDecomposeTarget(intake);
                      setChildTitles('');
                      setDecomposeOpen(true);
                    }}
                  >
                    <GitFork className="h-3.5 w-3.5" />
                    {t('issues.decompose')}
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={intake.phase !== 'spec_pr_open'}
                    onClick={() => {
                      setRevisionTarget(intake);
                      setRevisionFeedback('');
                    }}
                  >
                    {t('issues.reviseSpec')}
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    loading={pendingKey === `${intake.issueNumber}:author-spec`}
                    disabled={pendingKey !== null}
                    onClick={() => void runIssueAction(intake.issueNumber, 'author-spec')}
                  >
                    <Play className="h-3.5 w-3.5" />
                    {t('issues.action.authorSpec')}
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Manual Issue Action Modal */}
      <Modal
        open={topicOpen}
        onOpenChange={setTopicOpen}
        title={t('issues.newTopic')}
        description={t('issues.newTopicDescription')}
        size="md"
      >
        <form onSubmit={(event) => void createTopic(event)} className="space-y-4">
          <div>
            <label className="mb-1 block text-[12px] text-[var(--text-secondary)]">
              {t('issues.topicTitle')}
            </label>
            <Input
              value={topicDraft.title}
              onChange={(event) => setTopicDraft((current) => ({ ...current, title: event.target.value }))}
              required
            />
          </div>
          <div>
            <label className="mb-1 block text-[12px] text-[var(--text-secondary)]">
              {t('issues.topicBody')}
            </label>
            <Textarea
              rows={7}
              value={topicDraft.body}
              onChange={(event) => setTopicDraft((current) => ({ ...current, body: event.target.value }))}
            />
          </div>
          <div>
            <label className="mb-1 block text-[12px] text-[var(--text-secondary)]">
              {t('issues.topicProfile')}
            </label>
            <Select
              value={topicDraft.profile}
              onChange={(event) =>
                setTopicDraft((current) => ({
                  ...current,
                  profile: event.target.value as 'bugfix' | 'feature',
                }))
              }
            >
              <option value="bugfix">{t('issues.bugProfile')}</option>
              <option value="feature">{t('issues.featureProfile')}</option>
            </Select>
          </div>
          <label className="flex items-center gap-2 text-[12px] text-[var(--text-secondary)]">
            <input
              type="checkbox"
              checked={topicDraft.autoImplRequested}
              onChange={(event) =>
                setTopicDraft((current) => ({
                  ...current,
                  autoImplRequested: event.target.checked,
                }))
              }
            />
            {t('issues.autoImplement')}
          </label>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setTopicOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" variant="primary" loading={collaborationPending === 'topic'}>
              {t('issues.createTopic')}
            </Button>
          </div>
        </form>
      </Modal>

      <Modal
        open={Boolean(revisionTarget)}
        onOpenChange={(open) => !open && setRevisionTarget(null)}
        title={t('issues.reviseSpec')}
        description={t('issues.supersedeWarning')}
        size="sm"
      >
        <form onSubmit={(event) => void submitSpecRevision(event)} className="space-y-4">
          <Textarea
            rows={7}
            value={revisionFeedback}
            onChange={(event) => setRevisionFeedback(event.target.value)}
            placeholder={t('inbox.revisionPlaceholder')}
            required
          />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setRevisionTarget(null)}>
              {t('common.cancel')}
            </Button>
            <Button
              type="submit"
              variant="primary"
              loading={collaborationPending === `revise:${revisionTarget?.id}`}
            >
              {t('issues.submitRevision')}
            </Button>
          </div>
        </form>
      </Modal>

      <Modal
        open={triggerOpen}
        onOpenChange={setTriggerOpen}
        title={t('issues.triggerTitle')}
        description={t('issues.subtitle')}
        size="sm"
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void runIssueAction(issueNumber, actionKind);
          }}
          className="space-y-4"
        >
          <div>
            <label className="block text-[12px] text-[var(--text-secondary)] mb-1">
              {t('issues.issueNumber')}
            </label>
            <Input
              inputMode="numeric"
              placeholder={t('issues.issueNumberPlaceholder')}
              value={issueNumber}
              onChange={(e) => setIssueNumber(e.target.value)}
              required
            />
          </div>
          <div>
            <label className="block text-[12px] text-[var(--text-secondary)] mb-1">
              {t('issues.action')}
            </label>
            <Select
              value={actionKind}
              onChange={(e) => setActionKind(e.target.value as 'triage' | 'author-spec')}
            >
              <option value="triage">{t('issues.action.triggerTriage')}</option>
              <option value="author-spec">{t('issues.action.authorSpec')}</option>
            </Select>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setTriggerOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" variant="primary" loading={pendingKey !== null}>
              {t('common.submit')}
            </Button>
          </div>
        </form>
      </Modal>

      <Modal
        open={decomposeOpen}
        onOpenChange={setDecomposeOpen}
        title={t('issues.decomposeEpic', { issueNumber: decomposeTarget?.issueNumber ?? '' })}
        description={t('issues.childRequirements')}
        size="sm"
      >
        <form onSubmit={(event) => void runDecomposition(event)} className="space-y-4">
          <div>
            <label className="block text-[12px] text-[var(--text-secondary)] mb-1">
              {t('issues.childRequirements')}
            </label>
            <Textarea
              rows={8}
              value={childTitles}
              onChange={(event) => setChildTitles(event.target.value)}
              placeholder={t('issues.childRequirementsPlaceholder')}
              required
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setDecomposeOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button
              type="submit"
              variant="primary"
              loading={
                decomposeTarget !== null &&
                pendingKey === `decompose:${decomposeTarget.issueNumber}`
              }
            >
              {t('issues.decomposeSubmit')}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
