# Change 075b2: Publisher Fail-Closed Persistence & Multi-Replica Run Log / Token Budget Hardening

## Context & Problem Statement
Dual-engine Carbon Review of `v0.3.0` (`d711e14..ad569ec`) found two critical persistence and multi-replica defects in the publisher and observability engines:
1. **Publisher Proceeds After PostgreSQL Persistence Failure (`apps/control-plane/src/publisher-service.ts:423-511`)**: `TrustedEvidenceAndPublisher.publishIdempotently()` catches and logs `pgRepo.upsertPullRequestIntent()` failures instead of failing closed — permitting remote Forge `pushExact()` / `upsertReview()` side effects when the initial intent write failed, and returning HTTP 200 success when the final `open` state write failed.
2. **Multi-Replica Run Log Overwrite & Process-Local Token Budget (`apps/control-plane/src/observability.ts:97-291`)**:
   - `PersistentRunLogStore` caches the full JSON array per process and overwrites one shared object (`logs/<orgId>/<runId>.json`), causing two replicas sharing an `ObjectStore` to permanently erase each other's log entries (reproduced live during Carbon Review). It also updates `this.cache` before `putJson` succeeds and chains `previous.then(...)` without isolating prior rejections.
   - `TokenBudgetTracker` stores UTC daily usage solely in a process-local `Map`, losing totals on restart and splitting budgets across Control Plane replicas instead of supporting shared PostgreSQL (`daily_token_usage`) persistence.

## Proposed Changes
1. **Publisher Fail-Closed Persistence (`apps/control-plane/src/publisher-service.ts`, `apps/control-plane/src/publisher-service.test.ts`)**:
   - Before any remote Forge side effect (`grant` / `pushExact` / `upsertReview`), if `this.deps.pgRepo` is configured and initial `upsertPullRequestIntent(pr)` throws, report the persistence error, do **not** leave a misleading cached `intent` or proceed to Forge push, and throw a fail-closed error (`statusCode: 503`, `code: 'PUBLISH_INTENT_PERSISTENCE_FAILED'`).
   - After `upsertReview` succeeds, if the final `open` `upsertPullRequestIntent(pr)` fails, keep the in-memory PR record in `reconciling` state (with `externalId` / `url` preserved for reconciliation), report the persistence error, and throw a retryable reconciliation error (`statusCode: 503`, `code: 'PUBLISH_FINALIZE_PERSISTENCE_FAILED'`) so callers can safely invoke `reconcile-publish` until durable PG persistence succeeds.
   - Add unit tests verifying both failure paths (intent write failure aborts before `pushExact`/`upsertReview`; final write failure retains reconciling state and throws retryable error).
2. **Multi-Replica Safe `PersistentRunLogStore` (`apps/control-plane/src/observability.ts`, `apps/control-plane/src/observability.test.ts`)**:
   - Isolate write queue errors by chaining `previous.catch(() => undefined).then(...)` so a single failed append never rejects subsequent appends.
   - Never mutate `this.cache` before `this.objectStore.putJson(...)` succeeds.
   - Eliminate cross-replica lost updates: persist each append batch as a unique immutable chunk object (`logs/${orgId}/${runId}/chunks/${timestampMs}-${sequence}-${randomHex}.json`) and merge persisted chunks (or merge with shared persisted state when reading/appending across replicas without relying on an uninvalidated process-local cache), so two `PersistentRunLogStore` instances backed by the same `ObjectStore` observe and preserve every entry written by both replicas (supporting both `FileSystemObjectStore` and `S3CompatibleObjectStore` / mock `ObjectStore` via an index/chunk listing or shared store). Specifically: if `objectStore` has a `listKeys` or filesystem directory listing, enumerate chunk files; additionally maintain an append-safe merge strategy with unique chunk objects + latest read-through from backing storage so two separate `PersistentRunLogStore` instances sharing one `ObjectStore` NEVER overwrite or lose each other's entries!
   - Add a multi-replica unit test with two independent `PersistentRunLogStore` instances sharing one `ObjectStore` verifying that interleaved appends from Replica A and Replica B are both preserved and readable from both replicas, plus tests for write-failure cache integrity and queue isolation.
3. **PG-Backed `TokenBudgetTracker` (`apps/control-plane/src/observability.ts`, `apps/control-plane/src/observability.test.ts`)**:
   - Extend `TokenBudgetTracker` with optional PostgreSQL persistence (`pgPool?: Pool` option) and async shared methods `recordUsageDurable(orgId, tokens)`, `getDailyUsageDurable(orgId)`, and `checkBudgetDurable(orgId, dailyTokenBudget)` that atomically upsert/query `daily_token_usage` inside `withOrgTransaction(pgPool, orgId, ...)` (using UTC `usage_day`), while preserving existing synchronous in-memory methods (`recordUsage`, `getDailyUsage`, `checkBudget`) for backwards compatibility when `pgPool` is absent.
   - Add unit tests verifying both in-memory and mock-PG durable `recordUsageDurable` / `getDailyUsageDurable` / `checkBudgetDurable` flows across UTC day boundaries.

## Target Paths
- `apps/control-plane/src/publisher-service.ts`
- `apps/control-plane/src/publisher-service.test.ts`
- `apps/control-plane/src/observability.ts`
- `apps/control-plane/src/observability.test.ts`

## Verification
- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/control-plane test`

## Acceptance Criteria
- [ ] `TrustedEvidenceAndPublisher.publishIdempotently()` aborts fail-closed before calling `pushExact`/`upsertReview` when initial PG `upsertPullRequestIntent` fails, and throws a retryable reconciliation error (keeping `reconciling` state) when final `open` PG persistence fails.
- [ ] `PersistentRunLogStore` preserves all entries across two independent instances sharing one `ObjectStore` (zero cross-replica lost updates), never poisons its cache on failed `putJson`, and isolates prior queue rejections.
- [ ] `TokenBudgetTracker` supports atomic PostgreSQL `daily_token_usage` persistence via `recordUsageDurable`, `getDailyUsageDurable`, and `checkBudgetDurable` while remaining backwards-compatible in memory-only mode.
- [ ] `pnpm build`, `pnpm typecheck`, and `pnpm --filter @aidevos-open/control-plane test` all pass cleanly.

## Security & Architecture Invariants
- Fail-closed publication invariant preserved: never create unrecorded remote Forge side effects when PostgreSQL intent persistence fails.
- Multi-tenant RLS isolation preserved: all `daily_token_usage` queries execute strictly inside `withOrgTransaction(pool, orgId, ...)`.
