import React from 'react';
import { cn } from '../../lib/cn';

const controlBase = [
  'w-full rounded-[var(--radius-sm)] bg-[var(--surface-recessed)] text-[var(--text-primary)]',
  'border border-[var(--border-default)] px-2.5 text-[13px]',
  'placeholder:text-[var(--text-muted)]',
  'transition-colors duration-[120ms]',
  'focus:outline-none focus:border-[var(--border-focus)] focus:ring-2 focus:ring-[var(--accent-primary-muted)]',
  'disabled:opacity-50 disabled:cursor-not-allowed',
];

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
  ({ className, ...props }, ref) => (
    <input ref={ref} className={cn(controlBase, 'h-8', className)} {...props} />
  ),
);
Input.displayName = 'Input';

export const Select = React.forwardRef<HTMLSelectElement, React.SelectHTMLAttributes<HTMLSelectElement>>(
  ({ className, ...props }, ref) => (
    <select ref={ref} className={cn(controlBase, 'h-8 cursor-pointer', className)} {...props} />
  ),
);
Select.displayName = 'Select';

export const Textarea = React.forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement>>(
  ({ className, ...props }, ref) => (
    <textarea ref={ref} className={cn(controlBase, 'py-2 leading-relaxed', className)} {...props} />
  ),
);
Textarea.displayName = 'Textarea';
