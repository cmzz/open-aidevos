import React, { useState } from 'react';
import { AlertTriangle, CheckCircle2, Layers } from 'lucide-react';
import { cn } from '../../lib/cn';
import type { OverlapPreview } from '../../lib/types';
import { Badge } from '../ui/Badge';

interface WaveBarrierVisualizerProps {
  preview: OverlapPreview;
  className?: string;
}

export function WaveBarrierVisualizer({
  preview,
  className,
}: WaveBarrierVisualizerProps): React.ReactElement {
  const [highlightedConflictIdx, setHighlightedConflictIdx] = useState<number | null>(null);
  const activeConflict =
    highlightedConflictIdx !== null ? preview.conflicts[highlightedConflictIdx] ?? null : null;

  return (
    <div className={cn('space-y-4', className)}>
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--text-primary)]">
          <Layers className="h-4 w-4 text-[var(--accent-primary-text)]" />
          Pre-Dispatch Wave Execution Plan
        </div>
        <Badge variant={preview.conflictCount > 0 ? 'warning' : 'success'} dot>
          {preview.waves.length} wave{preview.waves.length === 1 ? '' : 's'} · {preview.conflictCount}{' '}
          path conflict{preview.conflictCount === 1 ? '' : 's'}
        </Badge>
      </div>

      {/* Wave Lanes */}
      <div className="space-y-3">
        {preview.waves.map((wave, idx) => (
          <React.Fragment key={wave.waveIndex}>
            {idx > 0 && (
              <div className="flex items-center gap-2 py-1">
                <div className="h-px flex-1 border-t border-dashed border-[var(--status-warning-border)]" />
                <span className="inline-flex items-center gap-1 rounded-full border border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--status-warning-fg)]">
                  <AlertTriangle className="h-3 w-3" />
                  Overlap Barrier — Waits for Wave {wave.waveIndex - 1}
                </span>
                <div className="h-px flex-1 border-t border-dashed border-[var(--status-warning-border)]" />
              </div>
            )}

            <div className="rounded-[var(--radius-md)] border border-[var(--border-default)] bg-[var(--surface-recessed)] p-3">
              <div className="flex items-center justify-between mb-2">
                <span className="text-[11.5px] font-mono-tabular font-semibold text-[var(--text-secondary)]">
                  WAVE {wave.waveIndex}
                </span>
                <span className="text-[11px] text-[var(--text-muted)]">
                  {wave.changeKeys.length} parallel candidate{wave.changeKeys.length === 1 ? '' : 's'}
                </span>
              </div>
              <div className="flex flex-wrap gap-2">
                {wave.changeKeys.map((ck) => {
                  const isHighlighted =
                    activeConflict && (activeConflict.changeA === ck || activeConflict.changeB === ck);
                  return (
                    <span
                      key={ck}
                      className={cn(
                        'inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] border px-2.5 py-1 text-[12px] font-mono-tabular transition-colors',
                        isHighlighted
                          ? 'border-[var(--status-warning-fg)] bg-[var(--status-warning-bg)] text-[var(--status-warning-fg)]'
                          : 'border-[var(--border-default)] bg-[var(--surface-elevated)] text-[var(--text-primary)]',
                      )}
                    >
                      <CheckCircle2 className="h-3 w-3 text-[var(--status-success-fg)] shrink-0" />
                      {ck}
                    </span>
                  );
                })}
              </div>
            </div>
          </React.Fragment>
        ))}
      </div>

      {/* Interactive Blast-Radius Conflicts */}
      {preview.conflicts.length > 0 && (
        <div className="space-y-1.5">
          <div className="text-[11px] font-semibold uppercase tracking-[0.04em] text-[var(--text-muted)]">
            Detected Target-Path Overlaps (click to highlight wave impact)
          </div>
          {preview.conflicts.map((conflict, idx) => {
            const active = highlightedConflictIdx === idx;
            return (
              <button
                key={idx}
                type="button"
                onClick={() => setHighlightedConflictIdx(active ? null : idx)}
                className={cn(
                  'w-full text-left rounded-[var(--radius-sm)] border px-3 py-2 text-[12px] cursor-pointer transition-colors',
                  active
                    ? 'border-[var(--status-warning-fg)] bg-[var(--status-warning-bg)]'
                    : 'border-[var(--status-warning-border)] bg-[var(--surface-recessed)] hover:bg-[var(--surface-hover)]',
                )}
              >
                <div className="flex items-center gap-1.5 font-mono-tabular text-[var(--status-warning-fg)] font-medium">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  <span>{conflict.changeA}</span>
                  <span className="text-[var(--text-muted)]">↔</span>
                  <span>{conflict.changeB}</span>
                </div>
                <div className="mt-1 font-mono-tabular text-[11.5px] text-[var(--text-secondary)] break-all">
                  Shared: {conflict.sharedPaths.join(', ')}
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
