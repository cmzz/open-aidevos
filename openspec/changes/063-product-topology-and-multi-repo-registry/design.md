# Design: 063-product-topology-and-multi-repo-registry

## 1. PostgreSQL 16 Schema (`packages/db/migrations/0006_product_topology.sql`)

Three new org-isolated tables extending the 21-table schema to 24 tables without mutating `projects`:

```sql
CREATE TABLE products (
  org_id uuid NOT NULL REFERENCES orgs(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  slug text NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
  name text NOT NULL CHECK (char_length(trim(name)) > 0),
  business_line text NOT NULL DEFAULT '',
  version_policy jsonb NOT NULL DEFAULT '{}'::jsonb,
  settings jsonb NOT NULL DEFAULT '{}'::jsonb,
  archived boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, slug)
);

CREATE TABLE product_projects (
  org_id uuid NOT NULL,
  product_id uuid NOT NULL,
  project_id uuid NOT NULL,
  repo_role text NOT NULL CHECK (
    repo_role IN ('api-contract', 'backend', 'frontend', 'mobile', 'infra', 'shared-lib', 'monorepo')
  ),
  contract_paths jsonb NOT NULL DEFAULT '[]'::jsonb,
  default_workflow_slug text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, product_id, project_id),
  FOREIGN KEY (org_id, product_id) REFERENCES products(org_id, id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, project_id) REFERENCES projects(org_id, id) ON DELETE RESTRICT
);

CREATE TABLE product_repo_edges (
  org_id uuid NOT NULL,
  product_id uuid NOT NULL,
  upstream_project_id uuid NOT NULL,
  downstream_project_id uuid NOT NULL,
  contract_kind text NOT NULL DEFAULT 'api' CHECK (
    contract_kind IN ('openapi', 'protobuf', 'ts-types', 'schema', 'sdk', 'api', 'infra')
  ),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, product_id, upstream_project_id, downstream_project_id),
  CHECK (upstream_project_id <> downstream_project_id),
  FOREIGN KEY (org_id, product_id, upstream_project_id)
    REFERENCES product_projects(org_id, product_id, project_id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, product_id, downstream_project_id)
    REFERENCES product_projects(org_id, product_id, project_id) ON DELETE CASCADE
);
```

### RLS & Role Grants
- Every table gets `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY` with policy:
  `USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid) WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)`.
- Grant `SELECT, INSERT, UPDATE, DELETE` on all 3 tables to `aidevos_app` (guarded by `IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'aidevos_app')`).

## 2. Domain Contracts (`packages/contracts`)
Add Zod schemas and TypeScript types:
- `ProductRepoRoleSchema`: `'api-contract' | 'backend' | 'frontend' | 'mobile' | 'infra' | 'shared-lib' | 'monorepo'`
- `ProductContractKindSchema`: `'openapi' | 'protobuf' | 'ts-types' | 'schema' | 'sdk' | 'api' | 'infra'`
- `ProductVersionPolicySchema`: optional configurable policy (`pattern`, `allowedBumps`, `requiredPrdSections`) — strictly generic, zero company hardcoding.
- `ProductSchema`, `CreateProductInputSchema`, `UpdateProductInputSchema`, `ProductMemberSchema`, `ProductRepoEdgeSchema`, `ProductTopologySchema` (product + members + edges + computed topological waves).

## 3. Topological Validation & Wave Computation (`packages/orchestration/src/product-topology.ts`)
- Export `validateProductTopologyDag(memberProjectIds: string[], edges: ProductRepoEdge[]): { ok: true; waves: string[][] } | { ok: false; code: 'PRODUCT_TOPOLOGY_CYCLE' | 'PRODUCT_TOPOLOGY_UNKNOWN_MEMBER'; message: string; cycleNodes?: string[] }`.
- Uses deterministic Kahn's algorithm (lexicographically sorted tie-breaking) to both reject cycles and compute wave buckets (`wave 1`, `wave 2`, ...), laying the exact foundation for `067` cross-repo wave barriers.

## 4. Control Plane API (`apps/control-plane/src/product-routes.ts`)
All endpoints execute inside `withOrgTransaction` (enforcing PG `FORCE RLS`) and respect RBAC (`viewer`+ for GET, `maintainer`+ for mutations):
- `GET /api/v1/products` — list org products (optional `?includeArchived=true`, `?businessLine=...`, `?q=...`) with member counts.
- `POST /api/v1/products` — create product (`409` on duplicate slug within org).
- `GET /api/v1/products/:productId` — get product with full topology (`members`, `edges`, `waves`).
- `PATCH /api/v1/products/:productId` — update metadata, `versionPolicy`, `settings`, `archived`.
- `PUT /api/v1/products/:productId/projects/:projectId` — attach/update repo membership (`repoRole`, `contractPaths`, `defaultWorkflowSlug`).
- `DELETE /api/v1/products/:productId/projects/:projectId` — detach repo (cascades incident edges).
- `PUT /api/v1/products/:productId/edges` — atomically replace or upsert product edges after `validateProductTopologyDag` check (`400 PRODUCT_TOPOLOGY_CYCLE` on cycle, `400 PRODUCT_TOPOLOGY_UNKNOWN_MEMBER` on unattached repo).

## 5. Security & Guardrails Alignment
- **Zero Commercialization**: `version_policy` and `settings` contain only engineering/delivery governance settings.
- **Forge-Agnostic Core**: `products` references `projects` by UUID only; zero GitHub/GitLab/Gitea protocol leakage.
- **Production Auth Posture**: Uses existing Fastify auth preHandler; never falls back to `x-tenant-id` or `default` org in `AUTH_MODE=oidc`.
