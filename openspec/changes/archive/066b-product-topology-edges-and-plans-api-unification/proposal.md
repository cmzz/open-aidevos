# Proposal: Product Topology Edge Editor, Delivery Plan Detail View & API Client Unification

## Motivation

Three user-facing gaps currently block end-to-end multi-repo product delivery in the Web Console:
1. Users cannot define repository dependency edges (`PUT /api/v1/products/:productId/edges`), edit `contractPaths`, detach repositories (`DELETE /api/v1/products/:productId/projects/:projectId`), or edit/archive products (`PATCH /api/v1/products/:productId`), leaving every attached repo stuck in Wave 1.
2. `/plans` lists plans without a `/plans/:planId` detail route showing per-wave item status, linked issue/run IDs, pinned upstream SHAs, or a manual `Advance Plan` (`POST /api/v1/delivery-plans/:planId/advance`) action, and clicking "View source requirement" drops the `?slug=` parameter.
3. `ProductsPage.tsx`, `DefectsWorkbench.tsx`, and `PlansPage.tsx` bypass `createApiClient` with raw `fetch(..., { credentials: 'include' })` calls (causing 401 in OIDC/PAT auth modes), and contain two direct contract bugs: AI Context draft generation reads `res.draftMarkdown` instead of `res.draft`, and the archived requirements toggle omits `includeArchived=true`.

## Target Paths

- apps/web/src/lib/types.ts
- apps/web/src/lib/api.ts
- apps/web/src/App.tsx
- apps/web/src/features/products/ProductsPage.tsx
- apps/web/src/features/products/DefectsWorkbench.tsx
- apps/web/src/features/plans/PlansPage.tsx
- apps/web/src/product-delivery.test.ts

## Design

### 1. Typed Product, Requirement & Delivery Plan API Client (`apps/web/src/lib/types.ts`, `apps/web/src/lib/api.ts`)

- Add typed interfaces for Product Topology (`Product`, `ProductProject`, `ProductRepoEdge`, `ProductTopology`), Requirement Delivery (`RequirementSummary`, `RequirementDetail`, `RequirementDefect`, `RequirementComment`), and Delivery Plans (`DeliveryPlan`, `DeliveryPlanItem`, `DeliveryPlanWithItems`, `DeliveryPlanAdvanceResult`).
- Add authenticated methods to `createApiClient` (so every request carries `getAuthHeaders()` Bearer/PAT headers, `credentials: 'same-origin'`, and triggers `onUnauthorized` on 401):
  - Products: `listProducts`, `getProduct`, `createProduct`, `updateProduct` (`PATCH /api/v1/products/:productId`), `upsertProductProject` (`PUT .../projects/:projectId` supporting `contractPaths`), `detachProductProject` (`DELETE .../projects/:projectId`), `replaceProductEdges` (`PUT .../edges`).
  - Requirements & Defects: `listRequirements` (supporting `includeArchived`), `getRequirement`, `updateRequirement`, `uploadRequirementPackage`, `validateRequirementPackage`, `publishRequirementRevision`, `confirmRequirementSnapshot`, `mintRequirementContextToken`, `mintDemoPreviewToken`, `generateRequirementAiContext` (reading `data.draft`), `createRequirementComment`, `updateRequirementComment`, `deleteRequirementComment`, `createRequirementDefect`, `updateRequirementDefect`, `uploadDefectAttachment`, `dispatchDefectBugfix`.
  - Delivery Plans: `listDeliveryPlans`, `getDeliveryPlan`, `createDeliveryPlan`, `advanceDeliveryPlan` (`POST /api/v1/delivery-plans/:planId/advance`).

### 2. Product Topology Edge Editor & Bug Fixes (`apps/web/src/features/products/ProductsPage.tsx`, `apps/web/src/features/products/DefectsWorkbench.tsx`)

- Replace all raw `fetch()` calls in `ProductsPage.tsx` and `DefectsWorkbench.tsx` with `api.*` methods from `useWorkspace()` (removing the local `apiJson` helper).
- Fix AI Context generation to read `res.draft` (not `res.draftMarkdown`).
- Fix the Archived requirements toggle to pass `includeArchived: showArchived` to `api.listRequirements(...)`.
- In the Product Topology tab:
  - Allow editing `contractPaths` (comma-separated globs) when attaching/updating a repo and detaching an attached repo (`DELETE .../projects/:projectId`).
  - Add a clean Dependency Edges editor allowing maintainers to add/remove `upstreamProjectId -> downstreamProjectId` edges with `contractKind` (`openapi`, `protobuf`, `ts-types`, `schema`, `sdk`, `api`, `infra`) and save via `PUT /api/v1/products/:productId/edges`, immediately refreshing the computed Kahn waves.
  - Add an Edit/Archive Product control (`PATCH /api/v1/products/:productId`) in the Product header.
- Refresh expired prototype preview tokens on "Refresh Prototype" via `api.mintDemoPreviewToken(...)` instead of reloading a stale token URL.

### 3. Delivery Plan Detail Route & Wave Controls (`apps/web/src/App.tsx`, `apps/web/src/features/plans/PlansPage.tsx`)

- Register `/plans/:planId` in `App.tsx` rendering `PlansPage`.
- Replace all raw `fetch()` calls in `PlansPage.tsx` with `api.*` methods from `useWorkspace()`.
- Support selecting a plan (and deep-linking `/plans/:planId`) to inspect every wave and `DeliveryPlanItem`: repo role, wave index, current state badge, linked `issueIntakeId` / `implRunId` (with clickable link to `/runs/:runId` when present), `pinnedUpstreamRefs` SHA chips, and a maintainer button to trigger `Advance / Reconcile Wave` (`POST /api/v1/delivery-plans/:planId/advance`).
- Fix the "View source requirement" link so it navigates to `/products?slug=<requirementSlug>` (or passes `productId` & `slug`) and `ProductsPage` honors the `slug` query param cleanly.

### 4. Frontend Unit Tests (`apps/web/src/product-delivery.test.ts`)

- Add unit tests verifying:
  - `createApiClient` sends `Authorization` headers (via `getHeaders`) for product edge updates, project detach, `listRequirements({ includeArchived: true })`, `generateRequirementAiContext` returning `draft`, `createDeliveryPlan`, `getDeliveryPlan`, and `advanceDeliveryPlan`.
  - Pure helper coverage for parsing `contractPaths` and constructing topology edge payloads.

## Acceptance Criteria

1. `ProductsPage.tsx`, `DefectsWorkbench.tsx`, and `PlansPage.tsx` perform all API calls through `createApiClient` (zero raw `fetch('/api/v1/...')` calls bypassing auth headers).
2. `ProductsPage.tsx` fixes AI Context draft extraction (`draft`), passes `includeArchived=true` when archived filter is enabled, and provides UI for product edit/archive, repo detach, `contractPaths`, and topology dependency edge editing (`PUT .../edges`).
3. `App.tsx` routes `/plans/:planId` to `PlansPage`, which renders per-wave item status, linked run links, pinned upstream refs, an `Advance Plan` button, and a working `?slug=` link back to `/products`.
4. `apps/web/src/product-delivery.test.ts` passes alongside all existing `@aidevos-open/web` tests, typecheck, and production build.

## Verification

- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/web test`
