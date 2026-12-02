import React from 'react';
import { FileSearch } from 'lucide-react';
import type { InvestigationSummary } from '../../issue-pipeline';
import { cn } from '../../lib/cn';
import { Badge } from '../ui/Badge';

interface InvestigationCardProps {
  summary: InvestigationSummary;
  className?: string;
}

export function InvestigationCard({ summary, className }: InvestigationCardProps): React.ReactElement {
  const confLower = summary.confidence.toLowerCase();
  const confVariant =
    confLower === 'high' ? 'success' : confLower === 'medium' ? 'warning' : 'danger';

  return (
    <div
      className={cn(
        'rounded-[var(--radius-md)] border border-[var(--border-default)] bg-[var(--surface-elevated)] p-4 space-y-3',
        className,
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--text-primary)]">
          <FileSearch className="h-4 w-4 text-[var(--accent-primary-text)]" />
          Investigation Report
        </div>
        <div className="flex items-center gap-1.5">
          <Badge variant="neutral">{summary.classification}</Badge>
          <Badge variant={confVariant}>Confidence: {summary.confidence}</Badge>
        </div>
      </div>

      {summary.citations.length > 0 && (
        <div>
          <div className="text-[11px] font-semibold uppercase tracking-[0.04em] text-[var(--text-muted)] mb-1.5">
            Grounded Citations
          </div>
          <div className="flex flex-wrap gap-1.5">
            {summary.citations.map((citation) => (
              <code
                key={citation}
                className="rounded-[var(--radius-xs)] border border-[var(--border-subtle)] bg-[var(--surface-recessed)] px-2 py-0.5 text-[11.5px] font-mono-tabular text-[var(--text-primary)]"
              >
                {citation}
              </code>
            ))}
          </div>
        </div>
      )}

      {summary.questions.length > 0 && (
        <div>
          <div className="text-[11px] font-semibold uppercase tracking-[0.04em] text-[var(--text-muted)] mb-1.5">
            Clarifying Questions
          </div>
          <ol className="list-decimal pl-5 space-y-1 text-[12.5px] text-[var(--text-secondary)]">
            {summary.questions.map((q) => (
              <li key={q}>{q}</li>
            ))}
          </ol>
        </div>
      )}
    </div>
  );
}
