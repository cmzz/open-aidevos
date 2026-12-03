import React from 'react';
import { cn } from '../../lib/cn';

export interface BrandMarkProps {
  className?: string;
  size?: number;
  title?: string;
}

export function BrandMark({
  className,
  size = 28,
  title,
}: BrandMarkProps): React.ReactElement {
  return (
    <svg
      aria-hidden={title ? undefined : true}
      aria-label={title}
      className={cn('shrink-0 text-[var(--accent-primary-text)]', className)}
      height={size}
      role={title ? 'img' : undefined}
      viewBox="0 0 32 32"
      width={size}
    >
      {title ? <title>{title}</title> : null}
      <rect
        x="1.25"
        y="1.25"
        width="29.5"
        height="29.5"
        rx="8.75"
        fill="var(--accent-primary-muted)"
        stroke="var(--accent-primary-border)"
        strokeWidth="1.5"
      />
      <path
        d="M7.25 8.5h6.6l4.15 7.5-4.15 7.5H7.25l4.15-7.5-4.15-7.5Z"
        fill="none"
        stroke="currentColor"
        strokeLinejoin="round"
        strokeWidth="2.15"
      />
      <path
        d="M24.75 8.5h-6.6l-4.15 7.5 4.15 7.5h6.6l-4.15-7.5 4.15-7.5Z"
        fill="none"
        stroke="currentColor"
        strokeLinejoin="round"
        strokeWidth="2.15"
      />
      <path d="m16 12.75 3.25 3.25L16 19.25l-3.25-3.25L16 12.75Z" fill="currentColor" />
    </svg>
  );
}
