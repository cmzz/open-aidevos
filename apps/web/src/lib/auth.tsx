import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { AuthInfo, HealthInfo } from './types';

interface AuthContextValue {
  health: HealthInfo | null;
  auth: AuthInfo | null;
  loading: boolean;
  requiresLogin: boolean;
  bearerToken: string;
  setBearerToken: (token: string) => void;
  clearSession: () => void;
  getAuthHeaders: (extra?: Record<string, string>) => Record<string, string>;
  refreshAuth: () => Promise<void>;
  notifyUnauthorized: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

/**
 * Zero-Secret Browser Auth Posture:
 * - In AUTH_MODE=oidc, Bearer tokens are kept strictly in React memory (never persisted to localStorage).
 * - Never falls back to x-tenant-id, default org, or hardcoded founder roles.
 */
export function AuthProvider({ children }: { children: React.ReactNode }): React.ReactElement {
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [auth, setAuth] = useState<AuthInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [requiresLogin, setRequiresLogin] = useState(false);
  const [bearerToken, setBearerTokenState] = useState('');
  const tokenRef = useRef('');

  const setBearerToken = useCallback((token: string) => {
    const trimmed = token.trim();
    tokenRef.current = trimmed;
    setBearerTokenState(trimmed);
  }, []);

  const getAuthHeaders = useCallback((extra: Record<string, string> = {}): Record<string, string> => {
    const headers: Record<string, string> = { ...extra };
    if (tokenRef.current) {
      headers.authorization = `Bearer ${tokenRef.current}`;
    }
    return headers;
  }, []);

  const refreshAuth = useCallback(async () => {
    setLoading(true);
    try {
      const [hRes, meRes] = await Promise.all([
        fetch('/healthz').catch(() => null),
        fetch('/api/v1/auth/me', { headers: getAuthHeaders() }).catch(() => null),
      ]);

      let detectedMode = 'dev';
      if (hRes && hRes.ok) {
        const hData = (await hRes.json()) as HealthInfo;
        setHealth(hData);
        if (hData.authMode) detectedMode = hData.authMode;
      }

      if (meRes && meRes.ok) {
        const me = (await meRes.json()) as {
          authMode?: string;
          identity?: { subject?: string; orgId?: string; roles?: string[] };
        };
        const authMode = me.authMode ?? detectedMode;
        const subject = me.identity?.subject;
        const isAuthenticated = Boolean(subject && subject !== 'unauthenticated');
        setAuth({
          authMode,
          subject: subject ?? 'unauthenticated',
          orgId: me.identity?.orgId,
          roles: me.identity?.roles ?? [],
          authenticated: isAuthenticated,
        });
        setRequiresLogin(authMode === 'oidc' && !isAuthenticated);
      } else if (meRes && meRes.status === 401) {
        setAuth({
          authMode: detectedMode,
          subject: 'unauthenticated',
          roles: [],
          authenticated: false,
        });
        setRequiresLogin(true);
      }
    } finally {
      setLoading(false);
    }
  }, [getAuthHeaders]);

  useEffect(() => {
    void refreshAuth();
  }, [refreshAuth]);

  const clearSession = useCallback(() => {
    tokenRef.current = '';
    setBearerTokenState('');
    if (auth?.authMode === 'oidc') {
      setRequiresLogin(true);
    }
  }, [auth?.authMode]);

  const notifyUnauthorized = useCallback(() => {
    setRequiresLogin(true);
  }, []);

  return (
    <AuthContext.Provider
      value={{
        health,
        auth,
        loading,
        requiresLogin,
        bearerToken,
        setBearerToken,
        clearSession,
        getAuthHeaders,
        refreshAuth,
        notifyUnauthorized,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
