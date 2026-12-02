import React, { createContext, useCallback, useContext, useState } from 'react';
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';
import { cn } from '../../lib/cn';

type ToastKind = 'ok' | 'err' | 'info';

interface ToastItem {
  id: string;
  kind: ToastKind;
  text: string;
}

interface ToastContextValue {
  pushToast: (kind: ToastKind, text: string) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export function ToastProvider({ children }: { children: React.ReactNode }): React.ReactElement {
  const [items, setItems] = useState<ToastItem[]>([]);

  const dismiss = useCallback((id: string) => {
    setItems((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const pushToast = useCallback(
    (kind: ToastKind, text: string) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setItems((prev) => [...prev.slice(-2), { id, kind, text }]);
      if (kind !== 'err') {
        setTimeout(() => dismiss(id), 4000);
      }
    },
    [dismiss],
  );

  return (
    <ToastContext.Provider value={{ pushToast }}>
      {children}
      <div
        aria-live="polite"
        className="fixed bottom-4 right-4 z-[60] flex flex-col gap-2 max-w-[420px] pointer-events-none"
      >
        {items.map((item) => (
          <div
            key={item.id}
            className={cn(
              'pointer-events-auto flex items-start gap-2.5 rounded-[var(--radius-md)] border px-3.5 py-2.5 text-[13px] shadow-[var(--shadow-popover)]',
              item.kind === 'err' &&
                'bg-[var(--surface-elevated)] border-[var(--status-danger-border)] text-[var(--status-danger-fg)]',
              item.kind === 'ok' &&
                'bg-[var(--surface-elevated)] border-[var(--status-success-border)] text-[var(--status-success-fg)]',
              item.kind === 'info' &&
                'bg-[var(--surface-elevated)] border-[var(--border-default)] text-[var(--text-primary)]',
            )}
          >
            {item.kind === 'err' ? (
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
            ) : item.kind === 'ok' ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
            ) : (
              <Info className="h-4 w-4 shrink-0 mt-0.5 text-[var(--status-info-fg)]" />
            )}
            <span className="flex-1 text-[var(--text-primary)] leading-snug">{item.text}</span>
            <button
              type="button"
              onClick={() => dismiss(item.id)}
              aria-label="Dismiss notification"
              className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast must be used within ToastProvider');
  return ctx;
}
