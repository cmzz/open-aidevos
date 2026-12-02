import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, Layers, Play, Plus, Sparkles } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { EmptyState } from '../../components/ui/EmptyState';
import { Input, Select } from '../../components/ui/Input';
import { Modal } from '../../components/ui/Modal';
import { useToast } from '../../components/ui/Toast';
import {
  extractDecomposedChangeKeys,
  extractSpecRevisionGeneration,
  formatIntakePhaseLabel,
  formatIssueSourceBadge,
} from '../../issue-pipeline';
import { useWorkspace } from '../../lib/workspace';

function badgeVariantForPhase(phase: string): 'info' | 'warning' | 'success' | 'neutral' {
  const p = phase.trim();
  if (p === 'investigating' || p === 'spec_authoring') return 'info';
  if (p === 'triage_queued' || p === 'awaiting_clarification' || p === 'superseding') return 'warning';
  if (p === 'spec_pr_open' || p === 'spec_merged' || p === 'impl_dispatched') return 'success';
  return 'neutral';
}

export function IssuesPage(): React.ReactElement {
  const { api, activeProject, activeProjectId, openSettings } = useWorkspace();
  const { pushToast } = useToast();
  const queryClient = useQueryClient();

  const [triggerOpen, setTriggerOpen] = useState(false);
  const [issueNumber, setIssueNumber] = useState('');
  const [actionKind, setActionKind] = useState<'triage' | 'author-spec'>('triage');
  const [pendingKey, setPendingKey] = useState<string | null>(null);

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
      pushToast('ok', `Triggered '${action}' for Issue #${cleanNum}.`);
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : `Failed to run ${action} on Issue #${cleanNum}.`);
    } finally {
      setPendingKey(null);
    }
  }

  if (!activeProject) {
    return (
      <div className="p-6 max-w-[1200px] mx-auto">
        <EmptyState
          icon={Layers}
          title="No repository selected"
          description="Register a Git repository to track upstream Issue → Spec Authoring → Implementation lineage."
          action={
            <Button variant="primary" size="sm" onClick={() => openSettings('repos')}>
              Register Repository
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
            Issue Intake Pipeline
          </h1>
          <p className="text-[12.5px] text-[var(--text-secondary)] mt-0.5">
            Org-isolated upstream issue triage, spec-authoring PR lineage, and automatic implementation dispatch.
          </p>
        </div>
        <Button variant="primary" size="sm" onClick={() => setTriggerOpen(true)}>
          <Plus className="h-3.5 w-3.5" />
          Trigger Issue Action
        </Button>
      </div>

      {intakesQuery.isLoading ? (
        <div className="surface-card p-8 text-center text-[13px] text-[var(--text-muted)]">
          Loading issue intakes...
        </div>
      ) : intakes.length === 0 ? (
        <EmptyState
          icon={Layers}
          title="No active issue intakes"
          description="Trigger triage or spec authoring on an existing Forge issue number to reserve a change key and start the pipeline."
          action={
            <Button variant="primary" size="sm" onClick={() => setTriggerOpen(true)}>
              <Plus className="h-3.5 w-3.5" />
              Trigger Issue Action
            </Button>
          }
        />
      ) : (
        <div className="surface-card divide-y divide-[var(--border-subtle)]">
          {intakes.map((intake) => {
            const decomposed = extractDecomposedChangeKeys(intake.metadata);
            const specGen = extractSpecRevisionGeneration(intake.metadata);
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
                      {formatIntakePhaseLabel(intake.phase)}
                    </Badge>
                    {intake.autoImplRequested && <Badge variant="accent">AUTO_IMPL</Badge>}
                  </div>

                  <div className="flex items-center gap-2 flex-wrap text-[12px] text-[var(--text-secondary)]">
                    <code className="font-mono-tabular rounded-[var(--radius-xs)] bg-[var(--surface-recessed)] border border-[var(--border-subtle)] px-1.5 py-0.5 text-[11.5px] text-[var(--text-primary)]">
                      {intake.reservedChangeKey}
                    </code>
                    <Badge variant="info">{intake.profile.toUpperCase()}</Badge>
                    {specGen !== null && (
                      <span className="font-mono-tabular text-[11.5px] text-[var(--text-muted)]">
                        spec-pr g{specGen}
                      </span>
                    )}
                    {decomposed.length > 0 && (
                      <span className="font-mono-tabular text-[11.5px] text-[var(--text-muted)]">
                        → {decomposed.join(', ')}
                      </span>
                    )}
                    {intake.issueUrl && (
                      <a
                        href={intake.issueUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-[var(--status-info-fg)] hover:underline"
                      >
                        Forge Issue
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>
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
                    Triage
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    loading={pendingKey === `${intake.issueNumber}:author-spec`}
                    disabled={pendingKey !== null}
                    onClick={() => void runIssueAction(intake.issueNumber, 'author-spec')}
                  >
                    <Play className="h-3.5 w-3.5" />
                    Author Spec
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Manual Issue Action Modal */}
      <Modal
        open={triggerOpen}
        onOpenChange={setTriggerOpen}
        title="Trigger Upstream Issue Action"
        description="Start a Triage investigation or dispatch a spec-authoring PR for an issue in the active repository."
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
            <label className="block text-[12px] text-[var(--text-secondary)] mb-1">Issue Number</label>
            <Input
              inputMode="numeric"
              placeholder="#42"
              value={issueNumber}
              onChange={(e) => setIssueNumber(e.target.value)}
              required
            />
          </div>
          <div>
            <label className="block text-[12px] text-[var(--text-secondary)] mb-1">Operator Action</label>
            <Select
              value={actionKind}
              onChange={(e) => setActionKind(e.target.value as 'triage' | 'author-spec')}
            >
              <option value="triage">Trigger Triage Investigation</option>
              <option value="author-spec">Author Repo-Native OpenSpec PR</option>
            </Select>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setTriggerOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={pendingKey !== null}>
              Run Action
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
