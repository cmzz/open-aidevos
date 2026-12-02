import React, { useState } from 'react';
import { AlertTriangle, Check, Copy } from 'lucide-react';
import { cn } from '../../lib/cn';

interface ShaPillProps {
  label: string;
  sha: string | null | undefined;
  length?: number;
  mismatch?: boolean;
  className?: string;
}

export function ShaPill({
  label,
  sha,
  length = 12,
  mismatch = false,
  className,
}: ShaPillProps): React.ReactElement {
  const [copied, setCopied] = useState(false);

  const handleCopy = async (event: React.MouseEvent) => {
    event.stopPropagation();
    if (!sha || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(sha);
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <button
      type="button"
      onClick={(e) => void handleCopy(e)}
      disabled={!sha}
      title={sha ? `${label}: ${sha} (click to copy)` : `${label}: pending`}
      className={cn(
        'inline-flex items-center gap-1.5 rounded-[var(--radius-xs)] border px-2 py-0.5 text-[11.5px] font-mono-tabular transition-colors',
        sha ? 'cursor-pointer hover:border-[var(--border-strong)]' : 'cursor-default opacity-70',
        mismatch
          ? 'bg-[var(--status-danger-bg)] border-[var(--status-danger-border)] text-[var(--status-danger-fg)]'
          : 'bg-[var(--surface-recessed)] border-[var(--border-default)] text-[var(--text-primary)]',
        className,
      )}
    >
      <span className="text-[10px] font-semibold uppercase tracking-[0.04em] text-[var(--text-muted)]">
        {label}
      </span>
      <span>{sha ? sha.slice(0, length) : 'pending'}</span>
      {mismatch ? (
        <AlertTriangle className="h-3 w-3 shrink-0" />
      ) : sha ? (
        copied ? (
          <Check className="h-3 w-3 text-[var(--status-success-fg)] shrink-0" />
        ) : (
          <Copy className="h-3 w-3 text-[var(--text-muted)] shrink-0" />
        )
      ) : null}
    </button>
  );
}
