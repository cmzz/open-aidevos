import React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '../../lib/cn';

const badgeVariants = cva(
  [
    'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5',
    'text-[11.5px] font-medium leading-4 whitespace-nowrap shrink-0',
  ],
  {
    variants: {
      variant: {
        neutral:
          'bg-[var(--surface-recessed)] text-[var(--text-secondary)] border-[var(--border-default)]',
        info: 'bg-[var(--status-info-bg)] text-[var(--status-info-fg)] border-[var(--status-info-border)]',
        success:
          'bg-[var(--status-success-bg)] text-[var(--status-success-fg)] border-[var(--status-success-border)]',
        warning:
          'bg-[var(--status-warning-bg)] text-[var(--status-warning-fg)] border-[var(--status-warning-border)]',
        danger:
          'bg-[var(--status-danger-bg)] text-[var(--status-danger-fg)] border-[var(--status-danger-border)]',
        attested:
          'bg-[var(--status-attested-bg)] text-[var(--status-attested-fg)] border-[var(--status-attested-border)]',
        accent:
          'bg-[var(--accent-primary-muted)] text-[var(--accent-primary-text)] border-[var(--accent-primary-border)]',
      },
    },
    defaultVariants: {
      variant: 'neutral',
    },
  },
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {
  dot?: boolean;
  pulse?: boolean;
}

export function Badge({ className, variant, dot, pulse, children, ...props }: BadgeProps): React.ReactElement {
  return (
    <span className={cn(badgeVariants({ variant }), className)} {...props}>
      {dot && (
        <span
          className={cn(
            'h-1.5 w-1.5 rounded-full bg-current shrink-0',
            pulse && 'animate-pulse',
          )}
        />
      )}
      {children}
    </span>
  );
}
