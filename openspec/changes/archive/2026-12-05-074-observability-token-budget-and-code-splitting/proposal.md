# Change 074: Persistent Run Logs, Labeled Prometheus & W3C Trace Propagation, Token Budget Enforcement, and Vite Route Code-Splitting

## Context & Problem Statement
To operate `aidevos-open` at enterprise scale across multi-replica deployments and deliver fast browser load times, four observability and performance gaps remain:
1. **Volatile Process-Local Run Logs**: `runLogs` in `apps/control-plane/src/app.ts` lives purely in a process-local `Map`, losing execution logs on restarts or across replicas.
2. **Minimal Unlabeled Metrics & No Trace Propagation**: `GET /metrics` exposes only 5 global counters with no HTTP request/latency/token labels, and incoming W3C `traceparent` headers are neither propagated nor echoed back.
3. **Unenforced `dailyTokenBudget`**: Org capacity policies accept `dailyTokenBudget` (engineering capacity limit), yet token consumption reported on task completion is never tracked or enforced on new run/batch dispatch.
4. **Monolithic Frontend Bundle (`~1.05 MB`)**: `apps/web/src/App.tsx` eagerly imports every feature page and `apps/web/vite.config.ts` configures no manual chunk splitting, producing a single oversized JS bundle.

## Proposed Changes
1. **Modular Observability & Budget Engine (`apps/control-plane/src/observability.ts`)**:
   - **`PersistentRunLogStore`**: Stores bounded per-run log buffers (max 200 entries / 64 KiB per run, max 500 cached runs in memory) and persists each run's JSON log array to `ObjectStore` (`logs/${orgId}/${runId}.json`) so `getEntries(orgId, runId)` falls back to `ObjectStore` on cold cache misses (surviving restarts and multi-replica reads).
   - **W3C `traceparent` Context Helper (`resolveTraceContext`)**: Parses valid incoming `traceparent` headers (`00-<32hex>-<16hex>-<2hex>`) or generates a fresh W3C `traceparent` + `traceId` + `spanId`, echoing `traceparent` on every HTTP response and stamping `traceId` onto persisted worker log entries.
   - **Labeled Prometheus Metrics Collector (`ControlPlaneMetrics`)**: Preserves all 5 existing counters (`aidevos_runs_dispatched_total`, `aidevos_prs_published_total`, `aidevos_webhooks_received_total`, `aidevos_worker_claims_total`, `aidevos_lease_reaps_total`) and adds labeled `aidevos_http_requests_total{method,status_class}`, `aidevos_http_request_duration_ms_sum` / `_count`, `aidevos_tokens_consumed_total{org_id}`, and `aidevos_token_budget_rejections_total`.
   - **`TokenBudgetTracker`**: Tracks per-org UTC-daily token usage (`recordUsage(orgId, tokens)`, `getDailyUsage(orgId)`, `checkBudget(orgId, dailyTokenBudget)`) strictly for engineering capacity governance (zero commercialization/billing concepts).
2. **Control Plane Integration (`apps/control-plane/src/app.ts`)**:
   - Wire `PersistentRunLogStore`, `ControlPlaneMetrics`, `TokenBudgetTracker`, and W3C `traceparent` `onRequest`/`onSend` hooks into `buildControlPlaneApp`.
   - Persist worker logs via `runLogStore.append(...)` in `POST /api/v1/worker/logs` and read via `await runLogStore.get(orgId, runId)` in `GET /api/v1/runs/:id/logs`.
   - Record reported `tokenUsage.totalTokens` (or `promptTokens + completionTokens`) on `POST /api/v1/worker/complete` and enforce `dailyTokenBudget` (when configured in org capacity policy) before dispatching runs in `POST /api/v1/runs` and `POST /api/v1/batches`, returning HTTP `429` (`error: 'daily_token_budget_exceeded'`).
   - Include current org `dailyTokensUsed` alongside capacity telemetry in `GET /api/v1/capacity` (backwards-compatible additive field).
3. **Frontend Route Lazy-Loading & Vendor Chunk Splitting (`apps/web/src/App.tsx`, `apps/web/vite.config.ts`)**:
   - Convert route pages in `apps/web/src/App.tsx` (`RunWorkbenchPage`, `FleetPage`, `PlansPage`, `ProductsPage`, `PrototypeHostPage`, `ReviewQueuePage`, `SettingsLayout`, `SpecsPage`) to `React.lazy()` wrapped in `<React.Suspense>` with a clean centered loading fallback.
   - Configure `build.rollupOptions.output.manualChunks` in `apps/web/vite.config.ts` to separate `vendor-react` (`react`, `react-dom`, `react-router-dom`, `@tanstack/react-query`), `vendor-radix` (`@radix-ui/`), and `vendor-icons` (`lucide-react`) so Vite emits multiple lean chunks instead of one monolith.
4. **Tests (`apps/control-plane/src/observability.test.ts`)**:
   - Verify `PersistentRunLogStore` recovers logs across cold instances via `FileSystemObjectStore`.
   - Verify W3C `traceparent` propagation & generation on HTTP responses.
   - Verify `/metrics` exposes both the original 5 counters and the new labeled HTTP/token metrics.
   - Verify `dailyTokenBudget` enforcement blocks new run dispatch with HTTP `429` once consumed tokens reach the configured limit.

## Target Paths
- `apps/control-plane/src/observability.ts`
- `apps/control-plane/src/observability.test.ts`
- `apps/control-plane/src/app.ts`
- `apps/web/src/App.tsx`
- `apps/web/vite.config.ts`

## Verification
- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/control-plane test`
- `pnpm --filter @aidevos-open/web test`

## Acceptance Criteria
- [ ] `PersistentRunLogStore` persists per-run logs into `ObjectStore` (`logs/<orgId>/<runId>.json`) and serves them across cold instances while preserving bounded memory limits and lease fencing.
- [ ] Every HTTP response includes a valid W3C `traceparent` header (propagating valid incoming `traceparent` trace IDs or generating new ones).
- [ ] `GET /metrics` preserves all 5 legacy counters and adds labeled `aidevos_http_requests_total`, duration summaries, `aidevos_tokens_consumed_total`, and `aidevos_token_budget_rejections_total`.
- [ ] `POST /api/v1/runs` and `POST /api/v1/batches` enforce org `dailyTokenBudget` (engineering capacity limit) with HTTP `429` (`daily_token_budget_exceeded`) after usage recorded via worker completion reaches the cap.
- [ ] `apps/web/src/App.tsx` lazy-loads route pages via `React.lazy()` + `Suspense` and `apps/web/vite.config.ts` splits vendor chunks (`vendor-react`, `vendor-radix`, `vendor-icons`), reducing the largest entry JS chunk well below 1 MB.
- [ ] `pnpm build`, `pnpm typecheck`, `pnpm --filter @aidevos-open/control-plane test`, and `pnpm --filter @aidevos-open/web test` all pass cleanly.

## Security & Architecture Invariants
- Zero commercialization: `dailyTokenBudget` is strictly an engineering capacity limit under `quota_policies`; zero billing/payment concepts introduced.
- Multi-tenant isolation: persisted run logs are keyed by `(orgId, runId)` and served only after verifying the run belongs to the authenticated `orgId`.
