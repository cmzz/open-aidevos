import React from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppShell } from './components/shell/AppShell';
import { AuthGate } from './components/shell/AuthGate';
import { ToastProvider } from './components/ui/Toast';
import { AuthProvider, useAuth } from './lib/auth';
import { I18nProvider, useI18n } from './lib/i18n';
import { ThemeProvider } from './lib/theme';
import { resolveSettingsPath, WorkspaceProvider } from './lib/workspace';

const RunWorkbenchPage = React.lazy(async () => ({
  default: (await import('./features/cockpit/RunWorkbenchPage')).RunWorkbenchPage,
}));
const FleetPage = React.lazy(async () => ({
  default: (await import('./features/fleet/FleetPage')).FleetPage,
}));
const PlansPage = React.lazy(async () => ({
  default: (await import('./features/plans/PlansPage')).PlansPage,
}));
const ProductsPage = React.lazy(async () => ({
  default: (await import('./features/products/ProductsPage')).ProductsPage,
}));
const PrototypeHostPage = React.lazy(async () => ({
  default: (await import('./features/products/PrototypeHostPage')).PrototypeHostPage,
}));
const ReviewQueuePage = React.lazy(async () => ({
  default: (await import('./features/reviews/ReviewQueuePage')).ReviewQueuePage,
}));
const SettingsLayout = React.lazy(async () => ({
  default: (await import('./features/settings/SettingsLayout')).SettingsLayout,
}));
const SpecsPage = React.lazy(async () => ({
  default: (await import('./features/specs/SpecsPage')).SpecsPage,
}));

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

function RouteLoadingFallback({ label }: { label: string }): React.ReactElement {
  return (
    <div
      className="min-h-[50vh] flex items-center justify-center bg-[var(--surface-canvas)] text-[13px] text-[var(--text-muted)]"
      role="status"
    >
      {label}
    </div>
  );
}

function ConsoleRoutes(): React.ReactElement {
  const { loading, requiresLogin } = useAuth();
  const { t } = useI18n();

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[var(--surface-canvas)] text-[13px] text-[var(--text-muted)]">
        {t('common.loading')}
      </div>
    );
  }

  if (requiresLogin) {
    return <AuthGate />;
  }

  return (
    <WorkspaceProvider>
      <React.Suspense fallback={<RouteLoadingFallback label={t('common.loading')} />}>
        <Routes>
          <Route path="/prototype" element={<PrototypeHostPage />} />
          <Route element={<AppShell />}>
            <Route index element={<Navigate to="/runs" replace />} />
            <Route path="/inbox" element={<ReviewQueuePage />} />
            <Route path="/products" element={<ProductsPage />} />
            <Route path="/plans" element={<PlansPage />} />
            <Route path="/plans/:planId" element={<PlansPage />} />
            <Route path="/runs" element={<FleetPage />} />
            <Route path="/specs" element={<SpecsPage />} />
            <Route path="/issues" element={<Navigate to="/plans?tab=issues" replace />} />
            <Route
              path="/settings"
              element={<Navigate to={resolveSettingsPath('general')} replace />}
            />
            <Route path="/settings/:section" element={<SettingsLayout />} />
            <Route path="/runs/:runId" element={<RunWorkbenchPage />} />
            <Route path="/runs/:runId/g/:generation" element={<RunWorkbenchPage />} />
            <Route path="/fleet" element={<Navigate to="/runs" replace />} />
            <Route path="/reviews" element={<Navigate to="/inbox" replace />} />
            <Route
              path="/templates"
              element={<Navigate to={resolveSettingsPath('templates')} replace />}
            />
            <Route
              path="/capacity"
              element={<Navigate to={resolveSettingsPath('capacity')} replace />}
            />
            <Route path="*" element={<Navigate to="/runs" replace />} />
          </Route>
        </Routes>
      </React.Suspense>
    </WorkspaceProvider>
  );
}

export function App(): React.ReactElement {
  return (
    <ThemeProvider>
      <I18nProvider>
        <QueryClientProvider client={queryClient}>
          <ToastProvider>
            <AuthProvider>
              <BrowserRouter>
                <ConsoleRoutes />
              </BrowserRouter>
            </AuthProvider>
          </ToastProvider>
        </QueryClientProvider>
      </I18nProvider>
    </ThemeProvider>
  );
}
