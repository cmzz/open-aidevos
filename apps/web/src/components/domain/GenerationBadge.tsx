import React from 'react';
import { cn } from '../../lib/cn';

interface GenerationBadgeProps {
  generation: number;
  stale?: boolean;
  className?: string;
}

export function GenerationBadge({
  generation,
  stale = false,
  className,
}: GenerationBadgeProps): React.ReactElement {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-[var(--radius-xs)] border px-1.5 py-0.5 text-[11px] font-mono-tabular font-semibold',
        stale
          ? 'bg-[var(--status-danger-bg)] border-[var(--status-danger-border)] text-[var(--status-danger-fg)] line-through opacity-80'
          : 'bg-[var(--surface-recessed)] border-[var(--border-default)] text-[var(--text-secondary)]',
        className,
      )}
    >
      g{generation}
      {stale && <span className="no-underline text-[10px] ml-0.5">STALE</span>}
    </span>
  );
}
