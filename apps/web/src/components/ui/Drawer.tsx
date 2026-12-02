import React from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { cn } from '../../lib/cn';

interface DrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  subtitle?: string;
  width?: 'md' | 'lg';
  headerActions?: React.ReactNode;
  children: React.ReactNode;
}

export function Drawer({
  open,
  onOpenChange,
  title,
  subtitle,
  width = 'md',
  headerActions,
  children,
}: DrawerProps): React.ReactElement {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-[var(--backdrop-overlay)] backdrop-blur-[2px]" />
        <Dialog.Content
          aria-describedby={undefined}
          className={cn(
            'fixed inset-y-0 right-0 z-50 flex flex-col bg-[var(--surface-elevated)]',
            'border-l border-[var(--border-default)] shadow-[var(--shadow-popover)]',
            'w-full max-w-[92vw] focus:outline-none',
            width === 'lg' ? 'sm:w-[620px]' : 'sm:w-[460px]',
          )}
        >
          <div className="flex items-start justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-3.5 shrink-0">
            <div className="min-w-0">
              <Dialog.Title className="text-[15px] font-semibold tracking-[-0.01em] text-[var(--text-primary)] truncate">
                {title}
              </Dialog.Title>
              {subtitle && (
                <p className="mt-0.5 text-[12px] text-[var(--text-secondary)] truncate">{subtitle}</p>
              )}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {headerActions}
              <Dialog.Close asChild>
                <button
                  type="button"
                  aria-label="Close drawer"
                  className="inline-flex h-7 w-7 items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </Dialog.Close>
            </div>
          </div>
          <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
