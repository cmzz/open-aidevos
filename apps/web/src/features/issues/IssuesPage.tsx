import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ChevronRight,
  ExternalLink,
  GitFork,
  Layers,
  MessageSquareText,
  Play,
  Plus,
  Search,
  Sparkles,
} from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Drawer } from '../../components/ui/Drawer';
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

export type IssueFilterTab =
  | 'all'
  | 'clarification'
  | 'inProgress'
  | 'specPrOpen'
  | 'landed';

export type PrimaryIssueAction =
  | 'clarify'
  | 'open_spec_pr'
  | 'author_spec'
  | 'inspect';

const phaseBuckets: Record<Exclude<IssueFilterTab, 'all'>, ReadonlySet<string>> = {
  clarification: new Set(['awaiting_clarification']),
  inProgress: new Set(['triage_queued', 'investigating', 'spec_authoring', 'superseding']),
  specPrOpen: new Set(['spec_pr_open']),
  landed: new Set(['spec_merged', 'impl_dispatched', 'closed']),
};

export function filterIssueIntakes(
  intakes: readonly IssueIntake[],
  tab: IssueFilterTab,
  query: string,
): IssueIntake[] {
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const allowedPhases = tab === 'all' ? null : phaseBuckets[tab];

  return intakes.filter((intake) => {
    if (allowedPhases && !allowedPhases.has(intake.phase.trim())) {
      return false;
    }
    if (!normalizedQuery) {
      return true;
    }

    return [intake.issueNumber, intake.title, intake.reservedChangeKey].some((value) =>
      value.toLocaleLowerCase().includes(normalizedQuery),
    );
  });
}

export function summarizeGateStates(gates: readonly AntiSlopGateState[]): {
  passed: number;
  failed: number;
  pending: number;
  total: number;
} {
  const summary = gates.reduce(
    (counts, gate) => {
      const countKey =
        gate.status === 'pass' ? 'passed' : gate.status === 'fail' ? 'failed' : 'pending';
      counts[countKey] += 1;
      return counts;
    },
    { passed: 0, failed: 0, pending: 0 },
  );

  return { ...summary, total: ANTI_SLOP_GATES.length };
}

export function resolvePrimaryIssueAction(
  intake: Pick<IssueIntake, 'phase' | 'metadata'>,
): PrimaryIssueAction {
  const phase = intake.phase.trim();
  if (phase === 'awaiting_clarification') return 'clarify';
  if (phase === 'spec_pr_open' && metadataText(intake.metadata?.specPrUrl)) {
    return 'open_spec_pr';
  }
  if (
    phase === 'triage_queued' ||
    phase === 'investigating' ||
    phase === 'spec_authoring' ||
    phase === 'superseding'
  ) {
    return 'author_spec';
  }
  return 'inspect';
}

export function IssuesPage({ embedded = false }: { embedded?: boolean } = {}): React.ReactElement {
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
  const [activeFilter, setActiveFilter] = useState<IssueFilterTab>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [detailIntakeId, setDetailIntakeId] = useState<string | null>(null);
  const [focusClarification, setFocusClarification] = useState(false);
  const clarificationRef = useRef<HTMLTextAreaElement>(null);

  const intakesQuery = useQuery({
    queryKey: ['issue-intakes', activeProjectId],
    queryFn: () => api.listIssueIntakes(activeProjectId!),
    enabled: Boolean(activeProjectId),
  });

  const intakes = intakesQuery.data ?? [];
  const detailTarget = intakes.find((intake) => intake.id === detailIntakeId) ?? null;
  const filteredIntakes = useMemo(
    () => filterIssueIntakes(intakes, activeFilter, searchQuery),
    [activeFilter, intakes, searchQuery],
  );
  const filterCounts = useMemo(
    () =>
      ({
        all: filterIssueIntakes(intakes, 'all', searchQuery).length,
        clarification: filterIssueIntakes(intakes, 'clarification', searchQuery).length,
        inProgress: filterIssueIntakes(intakes, 'inProgress', searchQuery).length,
        specPrOpen: filterIssueIntakes(intakes, 'specPrOpen', searchQuery).length,
        landed: filterIssueIntakes(intakes, 'landed', searchQuery).length,
      }) satisfies Record<IssueFilterTab, number>,
    [intakes, searchQuery],
  );

  useEffect(() => {
    if (!detailTarget || !focusClarification) return;
    clarificationRef.current?.focus();
    clarificationRef.current?.scrollIntoView({ block: 'center' });
  }, [detailTarget, focusClarification]);

  function openDetail(intake: IssueIntake, clarify = false): void {
    setDetailIntakeId(intake.id);
    setFocusClarification(clarify);
  }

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
      pushToast('err', t('issues.decompose.validation.required'));
      return;
    }
    if (children.length > 10) {
      pushToast('err', t('issues.decompose.validation.maximum'));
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
      <div className={embedded ? '' : 'mx-auto max-w-[1360px] px-5 py-6'}>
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
    <div className={embedded ? 'space-y-4' : 'mx-auto max-w-[1360px] space-y-5 px-5 py-6'}>
      <div className="flex items-center justify-between gap-4 flex-wrap">
        {embedded ? (
          <div className="text-[12.5px] text-[var(--text-secondary)]">
            {t('issues.subtitle')}
          </div>
        ) : (
          <div>
            <h1 className="text-[20px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
              {t('issues.title')}
            </h1>
            <p className="text-[12.5px] text-[var(--text-secondary)] mt-0.5">
              {t('issues.subtitle')}
            </p>
          </div>
        )}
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

      <div className="space-y-3">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div
            className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--surface-recessed)] p-1"
            role="tablist"
            aria-label={t('issues.pipeline')}
          >
            {([
              { id: 'all', labelKey: 'issues.filter.all' },
              { id: 'clarification', labelKey: 'issues.filter.needsClarification' },
              { id: 'inProgress', labelKey: 'issues.filter.inProgress' },
              { id: 'specPrOpen', labelKey: 'issues.filter.specPrOpen' },
              { id: 'landed', labelKey: 'issues.filter.landed' },
            ] as const).map((filter) => (
              <button
                key={filter.id}
                type="button"
                role="tab"
                aria-selected={activeFilter === filter.id}
                onClick={() => setActiveFilter(filter.id)}
                className={`h-7 rounded-[var(--radius-xs)] px-2.5 text-[12px] transition-colors cursor-pointer ${
                  activeFilter === filter.id
                    ? 'bg-[var(--surface-elevated)] text-[var(--text-primary)] shadow-[var(--highlight-inner)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {t(filter.labelKey)}
                <span className="ml-1.5 font-mono-tabular text-[11px] text-[var(--text-muted)]">
                  {filterCounts[filter.id]}
                </span>
              </button>
            ))}
          </div>

          <label className="relative w-full sm:w-[320px]">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
            <Input
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder={t('issues.searchPlaceholder')}
              aria-label={t('common.search')}
              className="pl-8"
            />
          </label>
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
        ) : filteredIntakes.length === 0 ? (
          <EmptyState
            icon={Search}
            title={t('issues.filter.empty')}
            description={t('issues.searchPlaceholder')}
            action={
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setActiveFilter('all');
                  setSearchQuery('');
                }}
              >
                {t('common.clear')}
              </Button>
            }
          />
        ) : (
          <div className="surface-card divide-y divide-[var(--border-subtle)]">
            {filteredIntakes.map((intake) => {
              const action = resolvePrimaryIssueAction(intake);
              const decomposed = extractDecomposedChangeKeys(intake.metadata);
              const specPrUrl = metadataText(intake.metadata?.specPrUrl);
              const triageSummary = readTriageSummary(intake.metadata?.triageReport);
              const gateSummary = summarizeGateStates(normalizeAntiSlopGates(intake.metadata));
              const issuePrefix = intake.issueNumber.replace(/^#/, '');
              const primaryLabel =
                action === 'clarify'
                  ? t('issues.action.answerClarification')
                  : action === 'open_spec_pr'
                    ? t('issues.action.reviewSpecPr')
                    : action === 'author_spec'
                      ? t('issues.action.authorSpecPr')
                      : t('issues.action.inspect');

              function handlePrimaryAction(): void {
                if (action === 'clarify') {
                  openDetail(intake, true);
                  return;
                }
                if (action === 'open_spec_pr' && specPrUrl) {
                  window.open(specPrUrl, '_blank', 'noopener,noreferrer');
                  return;
                }
                if (action === 'author_spec') {
                  void runIssueAction(intake.issueNumber, 'author-spec');
                  return;
                }
                openDetail(intake);
              }

              return (
                <div
                  key={`${intake.issueNumber}:${intake.reservedChangeKey}`}
                  role="button"
                  tabIndex={0}
                  onClick={() => openDetail(intake)}
                  onKeyDown={(event) => {
                    if (event.target !== event.currentTarget) return;
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      openDetail(intake);
                    }
                  }}
                  className="group flex cursor-pointer items-center gap-4 px-4 py-3 transition-colors hover:bg-[var(--surface-hover)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary-muted)]"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="shrink-0 font-mono-tabular text-[12px] text-[var(--text-muted)]">
                        #{intake.issueNumber}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-[14px] font-semibold text-[var(--text-primary)]">
                        {intake.title}
                      </span>
                      <Badge variant={badgeVariantForPhase(intake.phase)} dot>
                        {formatEnum('intakePhase', intake.phase)}
                      </Badge>
                      {intake.autoImplRequested && (
                        <Badge variant="accent">{t('issues.autoImplementation')}</Badge>
                      )}
                    </div>

                    <div className="mt-1 flex min-w-0 items-center gap-1.5 overflow-hidden text-[12px] text-[var(--text-muted)]">
                      <code className="shrink-0 font-mono-tabular text-[11.5px]">
                        {intake.reservedChangeKey}
                      </code>
                      <span aria-hidden="true">·</span>
                      <span className="shrink-0">
                        {intake.profile === 'feature'
                          ? t('issues.featureProfile')
                          : t('issues.bugProfile')}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="shrink-0">{formatIssueSourceBadge(intake.sourceKind)}</span>
                      {triageSummary && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="shrink-0">
                            {triageSummary.classification} · {triageSummary.confidence}
                          </span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span
                        className={`shrink-0 font-mono-tabular ${
                          gateSummary.failed > 0
                            ? 'text-[var(--status-danger-fg)]'
                            : gateSummary.passed === gateSummary.total
                              ? 'text-[var(--status-success-fg)]'
                              : ''
                        }`}
                      >
                        {t('issues.compactGateLabel')}{' '}
                        {t('issues.compactGateProgress', {
                          passed: gateSummary.passed,
                          total: gateSummary.total,
                        })}
                      </span>
                      {decomposed.length > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="shrink-0">
                            {t('issues.decomposedCount', { count: decomposed.length })}
                          </span>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    <Button
                      size="sm"
                      variant={
                        action === 'clarify'
                          ? 'primary'
                          : action === 'inspect'
                            ? 'ghost'
                            : 'secondary'
                      }
                      loading={
                        action === 'author_spec' && pendingKey === `${issuePrefix}:author-spec`
                      }
                      disabled={pendingKey !== null}
                      onClick={(event) => {
                        event.stopPropagation();
                        handlePrimaryAction();
                      }}
                    >
                      {primaryLabel}
                    </Button>
                    <ChevronRight className="h-4 w-4 text-[var(--text-muted)] transition-transform group-hover:translate-x-0.5" />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <Drawer
        open={Boolean(detailTarget)}
        onOpenChange={(open) => {
          if (!open) {
            setDetailIntakeId(null);
            setFocusClarification(false);
          }
        }}
        title={detailTarget ? `#${detailTarget.issueNumber} ${detailTarget.title}` : ''}
        subtitle={detailTarget?.reservedChangeKey}
        width="lg"
        headerActions={
          detailTarget && (
            <div className="flex items-center gap-1">
              {detailTarget.issueUrl && (
                <a
                  href={detailTarget.issueUrl}
                  target="_blank"
                  rel="noreferrer"
                  aria-label={t('issues.externalLink')}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)]"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
              )}
              {metadataText(detailTarget.metadata?.specPrUrl) && (
                <a
                  href={metadataText(detailTarget.metadata?.specPrUrl)}
                  target="_blank"
                  rel="noreferrer"
                  aria-label={t('issues.viewSpecPr')}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)]"
                >
                  <GitFork className="h-3.5 w-3.5" />
                </a>
              )}
            </div>
          )
        }
      >
        {detailTarget &&
          (() => {
            const body = metadataText(detailTarget.metadata?.body);
            const decomposed = extractDecomposedChangeKeys(detailTarget.metadata);
            const specGeneration = extractSpecRevisionGeneration(detailTarget.metadata);
            const specPrUrl = metadataText(detailTarget.metadata?.specPrUrl);
            const triageSummary = readTriageSummary(detailTarget.metadata?.triageReport);
            const gateStates = normalizeAntiSlopGates(detailTarget.metadata);

            return (
              <div className="space-y-5">
                {detailTarget.phase === 'awaiting_clarification' && (
                  <section
                    id="clarification-qa"
                    className="rounded-[var(--radius-sm)] border border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] p-3.5"
                  >
                    <div className="mb-2 flex items-center gap-2">
                      <MessageSquareText className="h-4 w-4 text-[var(--status-warning-fg)]" />
                      <h2 className="text-[13px] font-semibold text-[var(--status-warning-fg)]">
                        {t('issues.clarificationQa')}
                      </h2>
                    </div>
                    <div className="space-y-1.5 text-[12.5px] text-[var(--text-secondary)]">
                      {triageSummary?.questions.length ? (
                        triageSummary.questions.map((question) => <p key={question}>{question}</p>)
                      ) : (
                        <p>{t('issues.emptyQuestions')}</p>
                      )}
                    </div>
                    <form
                      onSubmit={(event) => {
                        event.preventDefault();
                        void submitClarification(detailTarget);
                      }}
                      className="mt-3 space-y-2"
                    >
                      <Textarea
                        ref={clarificationRef}
                        rows={4}
                        value={clarificationDrafts[detailTarget.id] ?? ''}
                        onChange={(event) =>
                          setClarificationDrafts((current) => ({
                            ...current,
                            [detailTarget.id]: event.target.value,
                          }))
                        }
                        placeholder={t('inbox.answerPlaceholder')}
                      />
                      <div className="flex justify-end">
                        <Button
                          type="submit"
                          size="sm"
                          variant="primary"
                          loading={collaborationPending === `clarify:${detailTarget.id}`}
                          disabled={!clarificationDrafts[detailTarget.id]?.trim()}
                        >
                          {t('issues.submitClarification')}
                        </Button>
                      </div>
                    </form>
                  </section>
                )}

                <section>
                  <h2 className="mb-2 text-[12px] font-semibold uppercase tracking-[0.08em] text-[var(--text-muted)]">
                    {t('issues.detailOverview')}
                  </h2>
                  <div className="flex items-center gap-2 flex-wrap">
                    <Badge variant={badgeVariantForPhase(detailTarget.phase)} dot>
                      {formatEnum('intakePhase', detailTarget.phase)}
                    </Badge>
                    <Badge variant="neutral">{formatIssueSourceBadge(detailTarget.sourceKind)}</Badge>
                    <Badge variant="info">
                      {detailTarget.profile === 'feature'
                        ? t('issues.featureProfile')
                        : t('issues.bugProfile')}
                    </Badge>
                    {detailTarget.autoImplRequested && (
                      <Badge variant="accent">{t('issues.autoImplementation')}</Badge>
                    )}
                  </div>
                  <div className="mt-2 flex items-center gap-3 text-[12px]">
                    <code className="font-mono-tabular text-[var(--text-secondary)]">
                      {detailTarget.reservedChangeKey}
                    </code>
                    {specGeneration !== null && (
                      <span className="font-mono-tabular text-[var(--text-muted)]">
                        {t('issues.nextGeneration')}: g{specGeneration}
                      </span>
                    )}
                  </div>
                  <div className="mt-2 flex items-center gap-3 text-[12px]">
                    {detailTarget.issueUrl && (
                      <a
                        href={detailTarget.issueUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-[var(--status-info-fg)] hover:underline"
                      >
                        {t('issues.externalLink')}
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                    {specPrUrl && (
                      <a
                        href={specPrUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-[var(--status-info-fg)] hover:underline"
                      >
                        {t('issues.viewSpecPr')}
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>
                </section>

                {body && (
                  <section>
                    <h2 className="mb-2 text-[12px] font-semibold uppercase tracking-[0.08em] text-[var(--text-muted)]">
                      {t('issues.detailRequirements')}
                    </h2>
                    <p className="whitespace-pre-wrap text-[13px] leading-6 text-[var(--text-secondary)]">
                      {body}
                    </p>
                  </section>
                )}

                {triageSummary && (
                  <section>
                    <h2 className="mb-2 text-[12px] font-semibold uppercase tracking-[0.08em] text-[var(--text-muted)]">
                      {t('issues.investigation')}
                    </h2>
                    <div className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] p-3.5">
                      <div className="flex items-center gap-2 text-[12px]">
                        <span className="font-medium text-[var(--text-primary)]">
                          {triageSummary.classification}
                        </span>
                        <span className="text-[var(--text-muted)]">·</span>
                        <span className="text-[var(--text-secondary)]">
                          {t('issues.confidence')}: {triageSummary.confidence}
                        </span>
                      </div>
                      {triageSummary.summary && (
                        <p className="mt-2 text-[12.5px] leading-5 text-[var(--text-secondary)]">
                          {triageSummary.summary}
                        </p>
                      )}
                      {triageSummary.citations.length > 0 && (
                        <div className="mt-3">
                          <div className="mb-1.5 text-[11px] font-medium text-[var(--text-muted)]">
                            {t('issues.citations')}
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {triageSummary.citations.map((citation) => (
                              <code
                                key={citation}
                                className="rounded-[var(--radius-xs)] border border-[var(--border-subtle)] px-1.5 py-0.5 text-[11.5px]"
                              >
                                {citation}
                              </code>
                            ))}
                          </div>
                        </div>
                      )}
                      {detailTarget.phase !== 'awaiting_clarification' &&
                        triageSummary.questions.length > 0 && (
                          <div className="mt-3">
                            <div className="mb-1 text-[11px] font-medium text-[var(--text-muted)]">
                              {t('issues.clarifyingQuestions')}
                            </div>
                            <div className="space-y-1 text-[12px] text-[var(--text-secondary)]">
                              {triageSummary.questions.map((question) => (
                                <p key={question}>{question}</p>
                              ))}
                            </div>
                          </div>
                        )}
                    </div>
                  </section>
                )}

                <section>
                  <h2 className="mb-2 text-[12px] font-semibold uppercase tracking-[0.08em] text-[var(--text-muted)]">
                    {t('issues.antiSlopGates')}
                  </h2>
                  <div className="grid grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-2">
                    {gateStates.map((gate) => (
                      <div
                        key={gate.key}
                        className="flex min-h-7 items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-1.5"
                      >
                        <span className="text-[12.5px] text-[var(--text-secondary)]">
                          {t(gate.labelKey)}
                        </span>
                        <Badge
                          variant={
                            gate.status === 'pass'
                              ? 'success'
                              : gate.status === 'fail'
                                ? 'danger'
                                : 'neutral'
                          }
                        >
                          {gate.status === 'pass'
                            ? t('issues.gate.pass')
                            : gate.status === 'fail'
                              ? t('issues.gate.fail')
                              : t('issues.gate.pending')}
                        </Badge>
                      </div>
                    ))}
                  </div>
                </section>

                {decomposed.length > 0 && (
                  <section>
                    <h2 className="mb-2 text-[12px] font-semibold uppercase tracking-[0.08em] text-[var(--text-muted)]">
                      {t('issues.decompose')}
                    </h2>
                    <div className="flex flex-wrap gap-1.5">
                      {decomposed.map((changeKey) => (
                        <Badge key={changeKey} variant="info">
                          {changeKey}
                        </Badge>
                      ))}
                    </div>
                  </section>
                )}

                <section>
                  <h2 className="mb-2 text-[12px] font-semibold uppercase tracking-[0.08em] text-[var(--text-muted)]">
                    {t('issues.detailWorkflowActions')}
                  </h2>
                  <div className="flex items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--surface-recessed)] p-2.5 flex-wrap">
                    <Button
                      size="sm"
                      variant="secondary"
                      loading={pendingKey === `${detailTarget.issueNumber}:triage`}
                      disabled={pendingKey !== null}
                      onClick={() => void runIssueAction(detailTarget.issueNumber, 'triage')}
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      {t('issues.action.triggerTriage')}
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        setDecomposeTarget(detailTarget);
                        setChildTitles('');
                        setDecomposeOpen(true);
                      }}
                    >
                      <GitFork className="h-3.5 w-3.5" />
                      {t('issues.decompose')}
                    </Button>
                    {detailTarget.phase === 'spec_pr_open' && (
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => {
                          setRevisionTarget(detailTarget);
                          setRevisionFeedback('');
                        }}
                      >
                        {t('issues.reviseSpec')}
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="primary"
                      loading={pendingKey === `${detailTarget.issueNumber}:author-spec`}
                      disabled={pendingKey !== null}
                      onClick={() => void runIssueAction(detailTarget.issueNumber, 'author-spec')}
                    >
                      <Play className="h-3.5 w-3.5" />
                      {t('issues.action.authorSpecPr')}
                    </Button>
                  </div>
                </section>
              </div>
            );
          })()}
      </Drawer>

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
