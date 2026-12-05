# Proposal: Production Lease Reaper, PG Rework Ref Update, Publisher Persistence & ObjectStore Containment

## Motivation

Four P0 production reliability defects currently affect non-dev deployments:
1. `apps/control-plane/src/server.ts` runs its periodic lease reaper via unauthenticated `app.inject({ method: 'POST', url: '/api/v1/admin/reap-leases' })`, which fails with HTTP 401 every 30 seconds under `AUTH_MODE=local` and `AUTH_MODE=oidc`, preventing crashed-worker recovery.
2. `packages/db/src/orchestration-repo.ts` increments `runs.generation` on `rework_loop` without updating `runs.source_ref` (`.../g1` remains stale for `g2`), risking branch collisions and `pull_requests` uniqueness conflicts on publish.
3. `packages/evidence/src/object-store.ts` checks root containment in `FileSystemObjectStore.putBytes`, but `getBytes` reads arbitrary `file://` URIs outside `this.root`.
4. `apps/control-plane/src/publisher-service.ts` swallows Postgres persistence errors with `.catch(() => undefined)` and appends indefinitely to unbounded in-memory arrays in Postgres mode.

## Target Paths

- apps/control-plane/src/app.ts
- apps/control-plane/src/server.ts
- apps/control-plane/src/publisher-service.ts
- apps/control-plane/src/publisher-service.test.ts
- packages/evidence/src/object-store.ts
- packages/evidence/src/object-store.test.ts
- packages/db/src/orchestration-repo.ts

## Design

### 1. In-Process Auth-Independent Lease Reaper (`apps/control-plane/src/app.ts`, `apps/control-plane/src/server.ts`)

- Expose an internal lease-reaping helper directly on the Fastify app instance built by `buildControlPlaneApp` (e.g., `reapExpiredLeasesInternal: () => Promise<{ reapedTaskIds: string[]; pgReaped: number }>`) sharing the exact same underlying reaper logic as `POST /api/v1/admin/reap-leases` without routing through HTTP auth/RBAC middleware.
- Update `apps/control-plane/src/server.ts` to call `reapExpiredLeasesInternal()` on each `LEASE_REAP_INTERVAL_MS` interval (logging errors rather than swallowing them silently) while keeping `POST /api/v1/admin/reap-leases` strictly `org_admin`-protected for external HTTP callers.

### 2. PG `rework_loop` `source_ref` Generation Update (`packages/db/src/orchestration-repo.ts`)

- Inside `PgOrchestrationRepository.completeTaskFenced` when taking a `rework_loop` edge to `nextGen`, update `source_ref` alongside `generation`:
  - `source_ref = regexp_replace(source_ref, '/g[0-9]+$', '/g' || $3::text)`
- Keep `generation`, `rework_left`, `head_sha = NULL`, `diff_sha = NULL`, and `state = 'running'` updates atomic in the same transaction.

### 3. Fail-Closed `FileSystemObjectStore.getBytes` Containment (`packages/evidence/src/object-store.ts`, `packages/evidence/src/object-store.test.ts`)

- In `FileSystemObjectStore.getBytes`, validate that the resolved `target` path stays inside `this.root` (`target === this.root || target.startsWith(this.root + path.sep)`), and after checking existence also verify `fs.realpathSync(target)` stays within `fs.realpathSync(this.root)` to block symlink escapes. Throw `ObjectStore path escape blocked: ${uri}` on violation.
- Add unit tests in `packages/evidence/src/object-store.test.ts` proving out-of-root `file://` URIs and symlinks pointing outside the store root are rejected fail-closed while valid in-root reads continue to succeed.

### 4. Durable Logging & Bounded Memory Cache in `TrustedEvidenceAndPublisher` (`apps/control-plane/src/publisher-service.ts`, `apps/control-plane/src/publisher-service.test.ts`)

- Accept optional `onPersistenceError?: (operation: string, error: unknown) => void` and `maxMemoryEntries?: number` (default `2000` when backed by Postgres) on `TrustedEvidenceAndPublisher` options.
- Replace every silent `.catch(() => undefined)` on Postgres persistence writes (`recordEvidence`, `appendAudit`, `upsertPullRequestIntent`, `markPullRequestState`) with explicit error reporting via `onPersistenceError` (defaulting to `console.error`).
- When backed by Postgres, trim in-memory `evidence`, `auditEvents`, and `pullRequests` caches to `maxMemoryEntries` (keeping the newest entries) so long-running control-plane replicas do not leak unbounded RAM while preserving exact behavior in pure in-memory mode.
- Add unit tests in `apps/control-plane/src/publisher-service.test.ts` covering `onPersistenceError` reporting on PG write failures, bounded cache trimming in PG mode, and `reapExpiredLeasesInternal()` working under `AUTH_MODE=local` and `AUTH_MODE=oidc` while HTTP `POST /api/v1/admin/reap-leases` still rejects unauthenticated callers with 401.

## Acceptance Criteria

1. `server.ts` invokes the internal lease reaper directly rather than unauthenticated `app.inject`, and `reapExpiredLeasesInternal()` succeeds under `AUTH_MODE=local` and `AUTH_MODE=oidc` while unauthenticated HTTP `POST /api/v1/admin/reap-leases` still returns 401.
2. `PgOrchestrationRepository.completeTaskFenced` updates `runs.source_ref` to `/g<nextGen>` on `rework_loop`.
3. `FileSystemObjectStore.getBytes` rejects out-of-root `file://` paths and symlink escapes fail-closed with unit test coverage.
4. `TrustedEvidenceAndPublisher` reports Postgres persistence errors instead of swallowing them silently and bounds in-memory caches in PG mode, with unit tests covering both.
5. `pnpm build`, `pnpm typecheck`, and `@aidevos-open/evidence`, `@aidevos-open/db`, `@aidevos-open/control-plane` tests all pass cleanly.

## Verification

- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/evidence test`
- `pnpm --filter @aidevos-open/db test`
- `pnpm --filter @aidevos-open/control-plane test`
