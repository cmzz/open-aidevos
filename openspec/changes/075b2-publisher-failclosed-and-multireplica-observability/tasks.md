# Tasks for Change 075b2

- [ ] 1. Update `TrustedEvidenceAndPublisher.publishIdempotently()` in `apps/control-plane/src/publisher-service.ts` to fail closed before remote Forge side effects on PG intent write failure and throw a retryable reconciliation error on final `open` write failure, with unit tests in `publisher-service.test.ts`.
- [ ] 2. Redesign `PersistentRunLogStore` in `apps/control-plane/src/observability.ts` to prevent multi-replica lost updates (verified by two independent instances sharing one `ObjectStore`), avoid caching before `putJson` succeeds, and isolate write-queue errors.
- [ ] 3. Extend `TokenBudgetTracker` in `apps/control-plane/src/observability.ts` with PG-backed `recordUsageDurable`, `getDailyUsageDurable`, and `checkBudgetDurable` using `daily_token_usage` inside `withOrgTransaction`, with unit tests in `observability.test.ts`.
- [ ] 4. Verify with `pnpm build`, `pnpm typecheck`, and `pnpm --filter @aidevos-open/control-plane test`.
