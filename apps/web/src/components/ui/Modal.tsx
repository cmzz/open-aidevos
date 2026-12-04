import React from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { cn } from '../../lib/cn';

interface ModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  footer?: React.ReactNode;
  children: React.ReactNode;
}

export function Modal({
  open,
  onOpenChange,
  title,
  description,
  size = 'md',
  footer,
  children,
}: ModalProps): React.ReactElement {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-[var(--backdrop-overlay)] backdrop-blur-[2px]" />
        <Dialog.Content
          aria-describedby={undefined}
          className={cn(
            'fixed left-1/2 top-1/2 z-50 -translate-x-1/2 -translate-y-1/2',
            'w-[calc(100vw-2rem)] max-h-[86vh] flex flex-col',
            'rounded-[var(--radius-lg)] bg-[var(--surface-popover)]',
            'border border-[var(--border-default)] shadow-[var(--shadow-popover)] focus:outline-none',
            size === 'sm' && 'max-w-[460px]',
            size === 'md' && 'max-w-[560px]',
            size === 'lg' && 'max-w-[740px]',
            size === 'xl' && 'max-w-[920px]',
          )}
        >
          <div className="flex items-start justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-3.5 shrink-0">
            <div className="min-w-0">
              <Dialog.Title className="text-[14.5px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
                {title}
              </Dialog.Title>
              {description && (
                <p className="mt-0.5 text-[12px] text-[var(--text-secondary)]">{description}</p>
              )}
            </div>
            <Dialog.Close asChild>
              <button
                type="button"
                aria-label="Close modal"
                className="inline-flex h-7 w-7 items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </Dialog.Close>
          </div>
          <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>
          {footer && (
            <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--surface-canvas)]/50 px-5 py-3 shrink-0 rounded-b-[var(--radius-lg)]">
              {footer}
            </div>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
