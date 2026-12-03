# Design: 063a-product-topology-schema-contracts-and-dag

## 1. PostgreSQL 16 Schema (`packages/db/migrations/0006_product_topology.sql`)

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

- Enable `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY` on all 3 tables with policy `USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid) WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)`.
- Grant `SELECT, INSERT, UPDATE, DELETE` to `aidevos_app` inside a guarded `DO $$ IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'aidevos_app') ... END $$;` block.

## 2. Contracts (`packages/contracts/src/index.ts`)
- Export `ProductRepoRoleSchema`, `ProductContractKindSchema`, `ProductVersionPolicySchema`, `ProductSchema`, `CreateProductInputSchema`, `UpdateProductInputSchema`, `ProductMemberSchema`, `UpsertProductMemberInputSchema`, `ProductRepoEdgeSchema`, `ProductTopologySchema` (including `waves: string[][]`), and corresponding TypeScript types.

## 3. Kahn DAG Validator (`packages/orchestration/src/product-topology.ts`)
- Export `validateProductTopologyDag(memberProjectIds: string[], edges: Array<{ upstreamProjectId: string; downstreamProjectId: string }>)`:
  - Returns `{ ok: true; waves: string[][] }` with deterministic lexicographical ordering per wave.
  - Returns `{ ok: false; code: 'PRODUCT_TOPOLOGY_UNKNOWN_MEMBER' | 'PRODUCT_TOPOLOGY_CYCLE'; message: string; cycleNodes?: string[] }`.

## 4. Repository (`packages/db/src/product-repo.ts`)
- Export `ProductRepository` interface, `PgProductRepository` (using `withOrgTransaction`), and `InMemoryProductRepository` for fast deterministic tests.
- Methods: `listProducts`, `getProduct`, `createProduct`, `updateProduct`, `upsertMember`, `removeMember`, `replaceEdges`.
