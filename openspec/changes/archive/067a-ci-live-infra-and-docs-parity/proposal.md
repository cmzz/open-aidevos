# Proposal: Fix CI Live-Infra Migration Parity & 31-Table Architecture Docs

## Motivation

`packages/db/migrations/` now contains 8 SQL migrations (`0001_initial.sql` through `0008_delivery_plans.sql`) defining 31 domain tables with `FORCE ROW LEVEL SECURITY`. However, `scripts/verify-live-infra.mjs` still hardcodes `applied1.length === 5`, which causes `pnpm verify:live` and the GitHub Actions `live-infra` CI job to fail. Meanwhile, `PROJECT.md`, `docs/architecture.md`, and `README.md` still describe 13-table / 21-table schemas without documenting the `0006`–`0008` multi-repo product topology, immutable requirement delivery, and delivery plan tables.

This change updates `scripts/verify-live-infra.mjs` to verify all migrations dynamically plus RLS isolation on the new product/requirement/delivery-plan tables, updates architecture docs while preserving all existing historical release guard strings, and adds regression tests in `docs-guard.test.ts`.

## Target Paths

- scripts/verify-live-infra.mjs
- PROJECT.md
- docs/architecture.md
- README.md
- packages/openspec/src/docs-guard.test.ts

## Design

### 1. Dynamic Migration & RLS Verification in `scripts/verify-live-infra.mjs`

- Read `packages/db/migrations/` dynamically using `fs.readdirSync`, filter `.sql` files sorted lexicographically, strip `.sql` to derive `expectedMigrations` (requiring at least all 8 current migrations `0001_initial` through `0008_delivery_plans`).
- Assert `applied1` matches `expectedMigrations` in exact length and order, and assert the second `runMigrations(adminPool)` call returns `[]` (idempotent no-op).
- Add a NOBYPASSRLS (`aidevos_app`) cross-org RLS isolation check verifying that rows inserted into `products` under Org A and Org B are strictly isolated (Org A queries see only Org A's product).

### 2. Architecture & README Schema Parity (Zero Commercialization, Historical Guards Intact)

- Update `PROJECT.md`, `docs/architecture.md`, and `README.md` to document the current **31-table** PostgreSQL 16 schema across 8 migrations (`0006_product_topology.sql`, `0007_requirement_delivery.sql`, `0008_delivery_plans.sql`), covering Product Topology (`products`, `product_projects`, `product_repo_edges`), Immutable Requirement Delivery (`requirements`, `requirement_snapshots`, `requirement_confirmations`, `requirement_defects`, `requirement_comments`), and Cross-Repo Delivery Plans (`delivery_plans`, `delivery_plan_items`), all protected by `FORCE ROW LEVEL SECURITY`.
- Preserve every existing `Phase D` (`13-table`) and `v0.2.0` (`21-table`) documentation string required by `packages/openspec/src/docs-guard.test.ts`, and maintain strict zero-commercialization wording.

### 3. Documentation & Live-Infra Guard Tests

- Add a test in `packages/openspec/src/docs-guard.test.ts` verifying:
  - `scripts/verify-live-infra.mjs` dynamically discovers migrations from `packages/db/migrations` and does not hardcode `applied1.length === 5`.
  - `PROJECT.md`, `docs/architecture.md`, and `README.md` document the 31-table schema and migrations `0006_product_topology.sql`, `0007_requirement_delivery.sql`, and `0008_delivery_plans.sql` with zero forbidden commercialization terms.

## Acceptance Criteria

1. `scripts/verify-live-infra.mjs` dynamically compares applied migrations against all `.sql` files in `packages/db/migrations/` (covering `0001_initial` through `0008_delivery_plans`) and verifies `aidevos_app` NOBYPASSRLS cross-org isolation on `products`.
2. `PROJECT.md`, `docs/architecture.md`, and `README.md` accurately document the 31-table schema and migrations `0006`–`0008` while preserving all existing historical Phase D and `v0.2.0` guard strings.
3. `packages/openspec/src/docs-guard.test.ts` passes all existing tests plus the new v0.3 schema/live-infra parity guard.
4. Workspace `pnpm build`, `pnpm typecheck`, and `@aidevos-open/openspec` tests pass cleanly.

## Verification

- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/openspec test`
