# Tasks: 069a-prod-lease-reaper-and-pg-runtime-hardening

- [ ] Expose an internal lease-reaping method on `buildControlPlaneApp` in `apps/control-plane/src/app.ts` and switch `apps/control-plane/src/server.ts` from unauthenticated `app.inject` to calling it directly.
- [ ] Update `runs.source_ref` to `/g<nextGen>` during `rework_loop` in `packages/db/src/orchestration-repo.ts`.
- [ ] Enforce root and symlink containment inside `FileSystemObjectStore.getBytes` in `packages/evidence/src/object-store.ts` and add tests in `packages/evidence/src/object-store.test.ts`.
- [ ] Replace silent `.catch(() => undefined)` DB error swallowing with explicit `onPersistenceError` reporting and bound in-memory caches in PG mode inside `apps/control-plane/src/publisher-service.ts`.
- [ ] Add regression tests in `apps/control-plane/src/publisher-service.test.ts` and run `pnpm build`, `pnpm typecheck`, and package test suites.
