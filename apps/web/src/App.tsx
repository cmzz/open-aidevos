import React from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppShell } from './components/shell/AppShell';
import { AuthGate } from './components/shell/AuthGate';
import { ToastProvider } from './components/ui/Toast';
import { RunWorkbenchPage } from './features/cockpit/RunWorkbenchPage';
import { FleetPage } from './features/fleet/FleetPage';
import { CapacityPage } from './features/governance/CapacityPage';
import { TemplatesPage } from './features/governance/TemplatesPage';
import { IssuesPage } from './features/issues/IssuesPage';
import { ReviewQueuePage } from './features/reviews/ReviewQueuePage';
import { SpecsPage } from './features/specs/SpecsPage';
import { AuthProvider, useAuth } from './lib/auth';
import { ThemeProvider } from './lib/theme';
import { WorkspaceProvider } from './lib/workspace';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

function ConsoleRoutes(): React.ReactElement {
  const { loading, requiresLogin } = useAuth();

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[var(--surface-canvas)] text-[13px] text-[var(--text-muted)]">
        Connecting to aidevos-open Control Plane...
      </div>
    );
  }

  if (requiresLogin) {
    return <AuthGate />;
  }

  return (
    <WorkspaceProvider>
      <Routes>
        <Route element={<AppShell />}>
          <Route index element={<Navigate to="/fleet" replace />} />
          <Route path="/fleet" element={<FleetPage />} />
          <Route path="/reviews" element={<ReviewQueuePage />} />
          <Route path="/specs" element={<SpecsPage />} />
          <Route path="/issues" element={<IssuesPage />} />
          <Route path="/runs/:runId" element={<RunWorkbenchPage />} />
          <Route path="/runs/:runId/g/:generation" element={<RunWorkbenchPage />} />
          <Route path="/templates" element={<TemplatesPage />} />
          <Route path="/capacity" element={<CapacityPage />} />
          <Route path="*" element={<Navigate to="/fleet" replace />} />
        </Route>
      </Routes>
    </WorkspaceProvider>
  );
}

export function App(): React.ReactElement {
  return (
    <ThemeProvider>
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <AuthProvider>
            <BrowserRouter>
              <ConsoleRoutes />
            </BrowserRouter>
          </AuthProvider>
        </ToastProvider>
      </QueryClientProvider>
    </ThemeProvider>
  );
}
