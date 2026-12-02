import React from 'react';
import { Bot, CheckCircle2, Clock, Cpu, RefreshCw, ShieldAlert, ShieldCheck, Terminal, XCircle } from 'lucide-react';
import { cn } from '../../lib/cn';
import type { EvidenceTask, WorkflowEdge, WorkflowNode } from '../../lib/types';

interface SopPipelineTrackProps {
  tasks?: EvidenceTask[];
  nodes?: WorkflowNode[];
  edges?: WorkflowEdge[];
  className?: string;
}

function kindIcon(kind: string) {
  switch (kind) {
    case 'agent':
      return Bot;
    case 'script':
      return Terminal;
    case 'human_gate':
      return ShieldCheck;
    default:
      return Cpu;
  }
}

function stateStyle(state?: string) {
  switch (state) {
    case 'succeeded':
    case 'published':
      return {
        border: 'border-[var(--status-success-border)] bg-[var(--status-success-bg)] text-[var(--status-success-fg)]',
        icon: CheckCircle2,
      };
    case 'running':
    case 'leased':
      return {
        border: 'border-[var(--status-info-border)] bg-[var(--status-info-bg)] text-[var(--status-info-fg)]',
        icon: RefreshCw,
      };
    case 'awaiting_review':
    case 'blocked':
      return {
        border: 'border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] text-[var(--status-warning-fg)]',
        icon: ShieldAlert,
      };
    case 'failed':
    case 'cancelled':
      return {
        border: 'border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] text-[var(--status-danger-fg)]',
        icon: XCircle,
      };
    default:
      return {
        border: 'border-[var(--border-default)] bg-[var(--surface-recessed)] text-[var(--text-secondary)]',
        icon: Clock,
      };
  }
}

/**
 * Strictly read-only declarative SOP node track (never a freeform drag-and-drop canvas).
 */
export function SopPipelineTrack({
  tasks,
  nodes,
  edges,
  className,
}: SopPipelineTrackProps): React.ReactElement {
  const items =
    tasks && tasks.length > 0
      ? tasks.map((t) => ({
          key: t.nodeKey,
          kind: t.kind,
          state: t.state,
          failureCode: t.failureCode,
        }))
      : (nodes ?? []).map((n) => ({
          key: n.key,
          kind: n.kind,
          state: undefined,
          failureCode: null,
        }));

  const failureLoops = (edges ?? []).filter((e) => e.kind === 'failure_loop');

  if (items.length === 0) {
    return (
      <div className={cn('text-[12px] text-[var(--text-muted)]', className)}>
        No SOP nodes recorded for this execution.
      </div>
    );
  }

  return (
    <div className={cn('space-y-2', className)}>
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
        {items.map((item, idx) => {
          const KindIcon = kindIcon(item.kind);
          const st = stateStyle(item.state);
          const StateIcon = st.icon;
          return (
            <React.Fragment key={`${item.key}-${idx}`}>
              <div
                className={cn(
                  'inline-flex items-center gap-2 rounded-[var(--radius-sm)] border px-2.5 py-1.5 shrink-0',
                  st.border,
                )}
              >
                <KindIcon className="h-3.5 w-3.5 shrink-0 opacity-85" />
                <div className="leading-tight">
                  <div className="text-[12px] font-medium font-mono-tabular text-[var(--text-primary)]">
                    {item.key}
                  </div>
                  <div className="text-[10.5px] opacity-85 flex items-center gap-1">
                    <span>{item.kind}</span>
                    {item.state && <span>· {item.state}</span>}
                    {item.failureCode && <span>[{item.failureCode}]</span>}
                  </div>
                </div>
                {item.state && (
                  <StateIcon
                    className={cn(
                      'h-3.5 w-3.5 shrink-0',
                      (item.state === 'running' || item.state === 'leased') && 'animate-spin',
                    )}
                  />
                )}
              </div>
              {idx < items.length - 1 && (
                <div className="h-px w-5 shrink-0 bg-[var(--border-strong)]" aria-hidden="true" />
              )}
            </React.Fragment>
          );
        })}
      </div>

      {failureLoops.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-[var(--text-secondary)]">
          <span className="text-[10.5px] uppercase tracking-[0.04em] font-semibold text-[var(--text-muted)]">
            Bounded Failure Loops:
          </span>
          {failureLoops.map((loop, idx) => (
            <span
              key={idx}
              className="inline-flex items-center gap-1 rounded-[var(--radius-xs)] border border-dashed border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] px-2 py-0.5 font-mono-tabular text-[var(--status-warning-fg)]"
            >
              {loop.from} ↺ {loop.to}
              {loop.maxLoops ? ` (max ${loop.maxLoops})` : ''}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
