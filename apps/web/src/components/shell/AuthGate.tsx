import React, { useState } from 'react';
import { KeyRound, Languages, LogIn, ShieldCheck, UserPlus } from 'lucide-react';
import { resolveAuthGateMode, useAuth } from '../../lib/auth';
import { useI18n } from '../../lib/i18n';
import { BrandMark } from '../ui/BrandMark';
import { Button } from '../ui/Button';
import { Input } from '../ui/Input';

function AuthField({
  id,
  label,
  ...props
}: React.InputHTMLAttributes<HTMLInputElement> & {
  id: string;
  label: string;
}): React.ReactElement {
  return (
    <label className="block">
      <span className="mb-1.5 block text-[12px] font-medium text-[var(--text-secondary)]">
        {label}
      </span>
      <Input id={id} {...props} />
    </label>
  );
}

function FormError({ message }: { message: string }): React.ReactElement | null {
  if (!message) return null;
  return (
    <div
      role="alert"
      className="rounded-[var(--radius-sm)] border border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] px-3 py-2 text-[12px] text-[var(--status-danger-fg)]"
    >
      {message}
    </div>
  );
}

function MemoryTokenForm(): React.ReactElement {
  const { refreshAuth, setBearerToken } = useAuth();
  const { t } = useI18n();
  const [token, setToken] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  async function handleSubmit(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    const trimmed = token.trim();
    if (!trimmed) return;
    setSubmitting(true);
    setError('');
    try {
      setBearerToken(trimmed);
      await refreshAuth();
    } catch {
      setError(t('auth.invalidToken'));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <details className="rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-recessed)]">
      <summary className="cursor-pointer px-3.5 py-2.5 text-[12px] font-medium text-[var(--text-secondary)]">
        {t('auth.patFallbackTitle')}
      </summary>
      <form onSubmit={(event) => void handleSubmit(event)} className="space-y-3 border-t border-[var(--border-subtle)] p-3.5">
        <p className="text-[12px] leading-relaxed text-[var(--text-muted)]">
          {t('auth.patFallbackDescription')} {t('auth.memoryOnlyNotice')}
        </p>
        <AuthField
          id="memory-token"
          label={t('auth.memoryToken')}
          type="password"
          autoComplete="off"
          data-1p-ignore="true"
          data-lpignore="true"
          placeholder={t('auth.memoryTokenPlaceholder')}
          value={token}
          onChange={(event) => setToken(event.target.value)}
          required
        />
        <FormError message={error} />
        <Button type="submit" variant="secondary" className="w-full" loading={submitting}>
          <KeyRound className="h-3.5 w-3.5" />
          {t('auth.authenticate')}
        </Button>
      </form>
    </details>
  );
}

export function AuthGate(): React.ReactElement {
  const {
    auth,
    authStatus,
    loginLocal,
    setupLocalAdmin,
  } = useAuth();
  const { t, toggleLocale } = useI18n();
  const gateMode = resolveAuthGateMode(authStatus, auth?.authMode ?? authStatus?.authMode);
  const [setup, setSetup] = useState({
    displayName: '',
    email: '',
    password: '',
    confirmPassword: '',
    orgSlug: '',
  });
  const [login, setLogin] = useState({ email: '', password: '' });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  async function handleSetup(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    if (setup.password !== setup.confirmPassword) {
      setError(t('auth.passwordMismatch'));
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      await setupLocalAdmin({
        displayName: setup.displayName.trim(),
        email: setup.email.trim(),
        password: setup.password,
        ...(setup.orgSlug.trim() ? { orgSlug: setup.orgSlug.trim() } : {}),
      });
      setSetup({
        displayName: '',
        email: '',
        password: '',
        confirmPassword: '',
        orgSlug: '',
      });
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : t('errors.generic'));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleLogin(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    setSubmitting(true);
    setError('');
    try {
      await loginLocal({
        email: login.email.trim(),
        password: login.password,
      });
      setLogin({ email: '', password: '' });
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : t('auth.invalidCredentials'));
    } finally {
      setSubmitting(false);
    }
  }

  const title =
    gateMode === 'setup'
      ? t('auth.setupTitle')
      : gateMode === 'oidc_login'
        ? t('auth.oidcLoginTitle')
        : t('auth.localLoginTitle');
  const description =
    gateMode === 'setup'
      ? t('auth.setupSubtitle')
      : gateMode === 'oidc_login'
        ? t('auth.oidcLoginDescription')
        : t('auth.localLoginSubtitle');

  return (
    <div className="relative flex min-h-screen items-center justify-center bg-[var(--surface-canvas)] px-4 py-10">
      <button
        type="button"
        onClick={toggleLocale}
        className="absolute right-5 top-5 inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-elevated)] px-2.5 text-[12px] font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
      >
        <Languages className="h-4 w-4" />
        中文 / EN
      </button>

      <div className="w-full max-w-[520px] surface-card p-6">
        <div className="mb-6 flex items-start gap-3">
          <BrandMark title="aidevos-open" size={42} />
          <div className="min-w-0">
            <h1 className="text-[17px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
              {title}
            </h1>
            <p className="mt-1 text-[12.5px] leading-relaxed text-[var(--text-secondary)]">
              {description}
            </p>
          </div>
        </div>

        {gateMode === 'setup' && (
          <form onSubmit={(event) => void handleSetup(event)} className="space-y-3">
            <AuthField
              id="setup-display-name"
              label={t('auth.displayName')}
              autoComplete="name"
              value={setup.displayName}
              onChange={(event) => setSetup((current) => ({ ...current, displayName: event.target.value }))}
              required
            />
            <AuthField
              id="setup-email"
              label={t('auth.email')}
              type="email"
              autoComplete="email"
              value={setup.email}
              onChange={(event) => setSetup((current) => ({ ...current, email: event.target.value }))}
              required
            />
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <AuthField
                id="setup-password"
                label={t('auth.password')}
                type="password"
                autoComplete="new-password"
                value={setup.password}
                onChange={(event) => setSetup((current) => ({ ...current, password: event.target.value }))}
                required
              />
              <AuthField
                id="setup-confirm-password"
                label={t('auth.confirmPassword')}
                type="password"
                autoComplete="new-password"
                value={setup.confirmPassword}
                onChange={(event) =>
                  setSetup((current) => ({ ...current, confirmPassword: event.target.value }))
                }
                required
              />
            </div>
            <AuthField
              id="setup-org-slug"
              label={`${t('auth.orgSlug')} (${t('common.optional')})`}
              autoComplete="organization"
              placeholder={t('auth.orgSlugPlaceholder')}
              value={setup.orgSlug}
              onChange={(event) => setSetup((current) => ({ ...current, orgSlug: event.target.value }))}
            />
            <FormError message={error} />
            <Button type="submit" variant="primary" className="w-full" loading={submitting}>
              <UserPlus className="h-3.5 w-3.5" />
              {submitting ? t('auth.creatingAdmin') : t('auth.createAdmin')}
            </Button>
          </form>
        )}

        {gateMode === 'local_login' && (
          <div className="space-y-4">
            <form onSubmit={(event) => void handleLogin(event)} className="space-y-3">
              <AuthField
                id="login-email"
                label={t('auth.email')}
                type="email"
                autoComplete="email"
                value={login.email}
                onChange={(event) => setLogin((current) => ({ ...current, email: event.target.value }))}
                required
              />
              <AuthField
                id="login-password"
                label={t('auth.password')}
                type="password"
                autoComplete="current-password"
                value={login.password}
                onChange={(event) => setLogin((current) => ({ ...current, password: event.target.value }))}
                required
              />
              <FormError message={error} />
              <Button type="submit" variant="primary" className="w-full" loading={submitting}>
                <LogIn className="h-3.5 w-3.5" />
                {submitting ? t('auth.signingIn') : t('auth.signIn')}
              </Button>
            </form>
            <MemoryTokenForm />
          </div>
        )}

        {gateMode === 'oidc_login' && (
          <div className="space-y-4">
            <Button
              variant="primary"
              className="w-full"
              disabled={!authStatus?.oidc.browserConfigured}
              onClick={() => window.location.assign('/api/v1/auth/oidc/login')}
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              {authStatus?.oidc.browserConfigured
                ? t('auth.signInWithOidc')
                : t('auth.oidcUnavailable')}
            </Button>
            <MemoryTokenForm />
          </div>
        )}
      </div>
    </div>
  );
}
