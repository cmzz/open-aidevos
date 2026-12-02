import React, { useState } from 'react';
import { KeyRound, ShieldCheck } from 'lucide-react';
import { useAuth } from '../../lib/auth';
import { Button } from '../ui/Button';
import { Input } from '../ui/Input';

export function AuthGate(): React.ReactElement {
  const { auth, setBearerToken, refreshAuth } = useAuth();
  const [tokenInput, setTokenInput] = useState('');
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    if (!tokenInput.trim()) return;
    setSubmitting(true);
    try {
      setBearerToken(tokenInput.trim());
      await refreshAuth();
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-[var(--surface-canvas)] px-4">
      <div className="w-full max-w-[440px] surface-card p-6">
        <div className="flex items-center gap-3 mb-5">
          <div className="flex h-10 w-10 items-center justify-center rounded-[var(--radius-md)] bg-[var(--accent-primary-muted)] border border-[var(--accent-primary-border)] text-[var(--accent-primary-text)]">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-[16px] font-semibold text-[var(--text-primary)] tracking-[-0.01em]">
              aidevos-open
            </h1>
            <p className="text-[12px] text-[var(--text-secondary)]">
              Enterprise OIDC Authentication Required ({auth?.authMode?.toUpperCase() ?? 'OIDC'})
            </p>
          </div>
        </div>

        <p className="text-[12.5px] text-[var(--text-secondary)] leading-relaxed mb-4">
          This control plane enforces fail-closed OIDC authentication with org-level Row Level Security.
          Tokens entered below are kept strictly in browser memory and are never written to{' '}
          <code className="font-mono-tabular text-[12px] text-[var(--text-primary)]">localStorage</code>.
        </p>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3">
          <div>
            <label
              htmlFor="oidc-memory-token"
              className="block text-[12px] font-medium text-[var(--text-secondary)] mb-1.5"
            >
              OIDC Bearer JWT (Memory-Only Session)
            </label>
            <Input
              id="oidc-memory-token"
              type="password"
              autoComplete="off"
              data-1p-ignore="true"
              data-lpignore="true"
              placeholder="Paste short-lived OIDC Bearer token..."
              value={tokenInput}
              onChange={(e) => setTokenInput(e.target.value)}
              required
            />
          </div>
          <Button type="submit" variant="primary" className="w-full" loading={submitting}>
            <KeyRound className="h-3.5 w-3.5" />
            Authenticate Session
          </Button>
        </form>
      </div>
    </div>
  );
}
