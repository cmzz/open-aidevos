# Proposal: 063-product-topology-and-multi-repo-registry

## Summary
Introduce the **Multi-System / Multi-Repo Product Topology Registry** as the foundational layer of `aidevos-open` v0.3 (Phase E), enabling an organization to group `1..N` existing Git repositories (`projects`) into a logical **Product / System** with explicit repository roles (`api-contract`, `backend`, `frontend`, `mobile`, `infra`, `shared-lib`, `monorepo`), exposed contract path globs, and an acyclic directed dependency graph (`product_repo_edges`) — with **zero breaking changes** to existing single-repo workflows.

## Motivation
Real-world software systems rarely live in a single Git repository. A single product requirement typically spans contract repositories, backend services, shared libraries, and web/mobile frontends. Before absorbing immutable product requirement packages (`064`), isolated HTML prototype previews (`065`), and `1 Requirement → N Repos` Delivery Plans (`066`–`067`), `aidevos-open` needs a clean, org-isolated, Forge-agnostic **Product Topology** layer above `projects` that preserves single-repo backward compatibility.

## Target Paths
- `packages/db/migrations/0006_product_topology.sql`
- `packages/contracts/src/index.ts`
- `packages/orchestration/src/product-topology.ts`
- `packages/orchestration/src/index.ts`
- `packages/orchestration/src/product-topology.test.ts`
- `packages/db/src/product-repo.ts`
- `packages/db/src/index.ts`
- `packages/db/src/product-repo.test.ts`
- `apps/control-plane/src/product-routes.ts`
- `apps/control-plane/src/index.ts`
- `apps/control-plane/src/product-routes.test.ts`

## Non-Goals
- Does NOT add `requirement_snapshots`, `defects`, `delivery_plans`, or HTML Demo preview yet (covered by `064`–`066`).
- Does NOT add any required `product_id` column to `projects`; existing single-repo workflows MUST continue working without creating any product.
- Does NOT introduce any billing, pricing, or commercialization fields (strictly honoring `AGENTS.md` #1).

## Acceptance Criteria
1. Migration `0006_product_topology.sql` cleanly creates `products`, `product_projects`, and `product_repo_edges` with composite `(org_id, ...)` PKs/FKs, `ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY`, and `aidevos_app` grants matching `0005_review_comments.sql`.
2. Adding or updating `product_repo_edges` validates acyclicity via Kahn's topological sort and rejects cycles (including self-loops and multi-hop cycles) with HTTP `400` and deterministic error code `PRODUCT_TOPOLOGY_CYCLE`.
3. Control Plane exposes RBAC-protected `/api/v1/products/*` CRUD + topology member/edge endpoints (`viewer` read, `maintainer`/`owner` write) under `AUTH_MODE=oidc` and dev/session auth with zero fallback to `default` org or hardcoded roles.
4. `pnpm typecheck`, `pnpm test`, and `pnpm build` pass with zero regressions on all existing single-repo tests.
