# Tasks: 066b-product-topology-edges-and-plans-api-unification

- [ ] Add typed Product Topology, Requirement Delivery, and Delivery Plan interfaces and authenticated `createApiClient` methods in `apps/web/src/lib/types.ts` and `apps/web/src/lib/api.ts`.
- [ ] Migrate `ProductsPage.tsx` and `DefectsWorkbench.tsx` off raw `fetch()` onto `createApiClient`, fix AI Context `draft` extraction and `includeArchived=true` filtering, wire preview token refresh, and add Product edit/archive, repo detach, `contractPaths`, and Topology Dependency Edge editor UI.
- [ ] Add `/plans/:planId` route in `apps/web/src/App.tsx`, migrate `PlansPage.tsx` onto `createApiClient`, render detailed per-wave item status / pinned SHAs / run links / `Advance Plan` button, and fix `?slug=` deep links back to `/products`.
- [ ] Add unit tests in `apps/web/src/product-delivery.test.ts` and verify `pnpm build`, `pnpm typecheck`, and `@aidevos-open/web` tests pass.
