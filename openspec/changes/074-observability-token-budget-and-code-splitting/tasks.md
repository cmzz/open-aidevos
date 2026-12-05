# Tasks for Change 074

- [ ] 1. Create `apps/control-plane/src/observability.ts` implementing `PersistentRunLogStore` (ObjectStore-backed with bounded LRU cache), W3C `traceparent` propagation, `ControlPlaneMetrics` (labeled Prometheus formatter), and `TokenBudgetTracker`.
- [ ] 2. Wire `PersistentRunLogStore`, `traceparent` request/response hooks, labeled `/metrics`, and `dailyTokenBudget` capacity enforcement into `apps/control-plane/src/app.ts`.
- [ ] 3. Convert route pages in `apps/web/src/App.tsx` to `React.lazy()` wrapped in `<React.Suspense>` and configure `manualChunks` (`vendor-react`, `vendor-radix`, `vendor-icons`) in `apps/web/vite.config.ts`.
- [ ] 4. Add comprehensive tests in `apps/control-plane/src/observability.test.ts` covering cold-restart log persistence, `traceparent` propagation, labeled `/metrics`, and `429 daily_token_budget_exceeded` enforcement.
- [ ] 5. Verify with `pnpm build`, `pnpm typecheck`, `pnpm --filter @aidevos-open/control-plane test`, and `pnpm --filter @aidevos-open/web test`.
