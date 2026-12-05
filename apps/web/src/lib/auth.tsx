import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createApiClient } from './api';
import type {
  AccountRole,
  AuthInfo,
  AuthMeResponse,
  AuthSessionResponse,
  AuthStatusInfo,
  HealthInfo,
  LoginLocalInput,
  SetupLocalAdminInput,
  UserProfile,
} from './types';

export type AuthGateMode = 'setup' | 'local_login' | 'oidc_login';

export function resolveAuthGateMode(
  authStatus: AuthStatusInfo | null | undefined,
  authMode?: string,
): AuthGateMode {
  const resolvedMode = authMode ?? authStatus?.authMode;
  if (resolvedMode === 'oidc') return 'oidc_login';
  if (resolvedMode === 'local' && authStatus?.setupRequired) return 'setup';
  return 'local_login';
}

export function isVerifiedMeAuthenticated(
  authMode: AuthMeResponse['authMode'] | string,
  meResponse: AuthMeResponse | null | undefined,
): boolean {
  const subject = meResponse?.identity?.subject?.trim();
  const hasVerifiedIdentity = Boolean(
    subject &&
    subject.toLowerCase() !== 'unauthenticated',
  );
  return hasVerifiedIdentity &&
    (authMode === 'dev' || authMode === 'local' || authMode === 'oidc');
}

interface AuthContextValue {
  health: HealthInfo | null;
  authStatus: AuthStatusInfo | null;
  auth: AuthInfo | null;
  user: UserProfile | null;
  membershipRole: AccountRole | null;
  loading: boolean;
  requiresLogin: boolean;
  bearerToken: string;
  setBearerToken: (token: string) => void;
  clearSession: () => void;
  getAuthHeaders: (extra?: Record<string, string>) => Record<string, string>;
  refreshAuth: () => Promise<void>;
  loginWithBearerToken: (token: string) => Promise<AuthMeResponse>;
  notifyUnauthorized: () => void;
  setupLocalAdmin: (input: SetupLocalAdminInput) => Promise<AuthSessionResponse>;
  loginLocal: (input: LoginLocalInput) => Promise<AuthSessionResponse>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }): React.ReactElement {
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [authStatus, setAuthStatus] = useState<AuthStatusInfo | null>(null);
  const [auth, setAuth] = useState<AuthInfo | null>(null);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [membershipRole, setMembershipRole] = useState<AccountRole | null>(null);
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

  const notifyUnauthorized = useCallback(() => {
    setRequiresLogin(true);
  }, []);

  const api = useMemo(
    () => createApiClient(getAuthHeaders, notifyUnauthorized),
    [getAuthHeaders, notifyUnauthorized],
  );

  const refreshAuth = useCallback(async () => {
    setLoading(true);
    try {
      const [healthResponse, statusResponse, meResponse] = await Promise.all([
        api.getHealth().catch(() => null),
        api.getAuthStatus().catch(() => null),
        api.getAuthMe().catch(() => null),
      ]);

      let detectedMode = 'dev';
      if (healthResponse) {
        setHealth(healthResponse);
        if (healthResponse.authMode) detectedMode = healthResponse.authMode;
      }

      setAuthStatus(statusResponse);

      const authMode = statusResponse?.authMode ?? meResponse?.authMode ?? detectedMode;
      const identity = meResponse?.identity ?? null;
      const subject = identity?.subject ?? 'unauthenticated';
      const isAuthenticated = isVerifiedMeAuthenticated(authMode, meResponse);

      setAuth({
        authMode,
        subject,
        orgId: identity?.orgId,
        roles: identity?.roles ?? [],
        authenticated: isAuthenticated,
      });
      setUser(meResponse?.user ?? null);
      setMembershipRole(meResponse?.membership?.role ?? null);
      setRequiresLogin((authMode === 'local' || authMode === 'oidc') && !isAuthenticated);
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void refreshAuth();
  }, [refreshAuth]);

  const loginWithBearerToken = useCallback(
    async (token: string): Promise<AuthMeResponse> => {
      const trimmed = token.trim();
      if (!trimmed) {
        throw new Error('Bearer token is required');
      }

      const candidateApi = createApiClient(() => ({
        authorization: `Bearer ${trimmed}`,
      }));

      try {
        const meResponse = await candidateApi.getAuthMe();
        if (!isVerifiedMeAuthenticated(meResponse.authMode, meResponse)) {
          throw new Error('Bearer token did not resolve to a verified identity');
        }

        const identity = meResponse.identity;
        setBearerToken(trimmed);
        setAuth({
          authMode: meResponse.authMode,
          subject: identity?.subject ?? 'unauthenticated',
          orgId: identity?.orgId,
          roles: identity?.roles ?? [],
          authenticated: true,
        });
        setUser(meResponse.user ?? null);
        setMembershipRole(meResponse.membership?.role ?? null);
        setRequiresLogin(false);
        return meResponse;
      } catch (error) {
        setBearerToken('');
        setRequiresLogin(true);
        throw error;
      }
    },
    [setBearerToken],
  );

  const clearSession = useCallback(() => {
    tokenRef.current = '';
    setBearerTokenState('');
    if (auth?.authMode === 'local' || auth?.authMode === 'oidc') {
      setRequiresLogin(true);
    }
  }, [auth?.authMode]);

  const setupLocalAdmin = useCallback(
    async (input: SetupLocalAdminInput): Promise<AuthSessionResponse> => {
      const response = await api.setupLocalAdmin(input);
      setBearerToken('');
      await refreshAuth();
      return response;
    },
    [api, refreshAuth, setBearerToken],
  );

  const loginLocal = useCallback(
    async (input: LoginLocalInput): Promise<AuthSessionResponse> => {
      const response = await api.loginLocal(input);
      setBearerToken('');
      await refreshAuth();
      return response;
    },
    [api, refreshAuth, setBearerToken],
  );

  const logout = useCallback(async () => {
    try {
      await api.logoutSession();
    } finally {
      setBearerToken('');
      setUser(null);
      setMembershipRole(null);
      await refreshAuth();
    }
  }, [api, refreshAuth, setBearerToken]);

  return (
    <AuthContext.Provider
      value={{
        health,
        authStatus,
        auth,
        user,
        membershipRole,
        loading,
        requiresLogin,
        bearerToken,
        setBearerToken,
        clearSession,
        getAuthHeaders,
        refreshAuth,
        loginWithBearerToken,
        notifyUnauthorized,
        setupLocalAdmin,
        loginLocal,
        logout,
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
