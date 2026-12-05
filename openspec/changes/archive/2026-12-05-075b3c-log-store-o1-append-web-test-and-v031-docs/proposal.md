# Change 075b3c: O(1) Run Log Chunk Appends, Web Test Parity & v0.3.1 Documentation Guards

## Context & Problem Statement
Three remaining polish items block a 100% green `v0.3.1` release and GitHub Actions CI:
1. **Run Log Append O(N²) Latency (`apps/control-plane/src/observability.ts`)**: `PersistentRunLogStore.appendEntries` calls `readPersisted` (reading all existing chunk files) and rewrites `logKey` on every single append, and `append()` calls `getEntries()` (re-reading all chunks again). Under heavy parallel CI load, `app.test.ts`'s 250-append persistence test risks hitting the 5s vitest timeout.
2. **Stale Private Model Name in Web Unit Test (`apps/web/src/settings-hub.test.ts:237`)**: PR #93 purged `auto/gpt-6.1-sol` from `resolveRecommendedModels`, leaving `settings-hub.test.ts:237` expecting `'auto/gpt-6.1-sol'` instead of `'gpt-5-codex'`, which fails GitHub Actions CI.
3. **v0.3.1 Schema & Docs Parity (`README.md`, `docs/architecture.md`, `docs/quickstart.md`, `.env.example`, `packages/openspec/src/docs-guard.test.ts`)**: Documentation and `docs-guard.test.ts` still describe `v0.3.0` (`32-table PostgreSQL 16 schema`, `9 migrations`, `0009`) and `open-aidevos-sandbox-node:0.3.0`, whereas `v0.3.1` introduces `0010_v031_hardening.sql` (`33-table PostgreSQL 16 schema`, `10 migrations`) and `0.3.1` GHCR images.

## Proposed Changes
1. **O(1) Chunk-Only Append in `PersistentRunLogStore` (`apps/control-plane/src/observability.ts`, `apps/control-plane/src/observability.test.ts`)**:
   - When the object store supports chunk listing (`listKeys` or `kind === 'filesystem'`), write ONLY the new immutable chunk object in `appendEntries` (no `readPersisted` scan and no `logKey` rewrite on each append). Update the in-process bounded cache from existing cache + incoming entries (still only after `putJson` succeeds, preserving fail-closed write semantics).
   - Keep `getEntries(orgId, runId)` reading all persisted chunks from object storage so multi-replica readers always observe every replica's appended chunks without stale cache blindness.
   - Retain the `logKey` fallback path when chunk listing is unsupported.
   - Add/verify a fast multi-append & multi-replica test in `apps/control-plane/src/observability.test.ts`.
2. **Fix Public Model Assertion (`apps/web/src/settings-hub.test.ts`)**:
   - Update line 237 from `expect(resolveRecommendedModels(undefined, 'codex')).toContain('auto/gpt-6.1-sol')` to `expect(resolveRecommendedModels(undefined, 'codex')).toContain('gpt-5-codex')`.
3. **v0.3.1 Documentation & Guard Parity (`README.md`, `docs/architecture.md`, `docs/quickstart.md`, `.env.example`, `packages/openspec/src/docs-guard.test.ts`)**:
   - Document `v0.3.1` (`33-table PostgreSQL 16 schema`, `10 migrations`, `0001_initial.sql` through `0010_v031_hardening.sql` adding `daily_token_usage`, `oidc_pkce_states.browser_binding_hash`, durable delivery plan pins, and nullable `delivery_plans.initiated_by_user_id`) in `README.md`, `docs/architecture.md`, and `docs/quickstart.md` while keeping historical `v0.3.0` (`32-table`, `9 migrations`, `0009`) context intact.
   - Update `.env.example` sandbox pull hint from `0.3.0` to `0.3.1` and update `packages/openspec/src/docs-guard.test.ts` to guard `v0.3.1`, `33-table PostgreSQL 16 schema`, `10 migrations`, `0010_v031_hardening.sql`, and `docker pull ghcr.io/cmzz/open-aidevos-sandbox-node:0.3.1`.

## Target Paths
- `apps/control-plane/src/observability.ts`
- `apps/control-plane/src/observability.test.ts`
- `apps/web/src/settings-hub.test.ts`
- `README.md`
- `docs/architecture.md`
- `docs/quickstart.md`
- `.env.example`
- `packages/openspec/src/docs-guard.test.ts`

## Verification
- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/control-plane exec vitest run src/observability.test.ts src/app.test.ts`
- `pnpm --filter @aidevos-open/web test`
- `pnpm --filter @aidevos-open/openspec test`

## Acceptance Criteria
- [ ] `PersistentRunLogStore.append` writes O(1) chunks without O(N²) re-reads while `getEntries` preserves multi-replica visibility across independent store instances.
- [ ] `apps/web/src/settings-hub.test.ts` asserts public model `'gpt-5-codex'` and all `@aidevos-open/web` tests pass.
- [ ] `README.md`, `docs/architecture.md`, `docs/quickstart.md`, `.env.example`, and `packages/openspec/src/docs-guard.test.ts` reflect `v0.3.1` (`33-table PostgreSQL 16 schema`, `10 migrations`, `0010_v031_hardening.sql`, `0.3.1` GHCR image) and all tests pass.

## Security & Architecture Invariants
- Zero commercialization terms, zero private model defaults, fail-closed write semantics (never cache entries if `putJson` fails).
