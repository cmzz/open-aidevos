# Tasks for Change 075a

- [ ] 1. Unify `createObjectStoreFromEnv()` in `packages/evidence/src/object-store.ts` to read `OBJECT_STORE_*` and `S3_*` and fail closed on incomplete `OBJECT_STORE_MODE=s3`, with tests in `packages/evidence/src/object-store.test.ts`.
- [ ] 2. Enforce optional `VAULT_ALLOWED_PATH_PREFIXES` allowlist in `packages/forge/src/secret-resolver.ts` and fail-closed explicit `forgeSecretRef` resolution in `apps/control-plane/src/app.ts` (no global token fallback), with unit tests.
- [ ] 3. Wire `bundleResolver` into all 4 Forge adapters and return `candidateBundleDigest` + `g-1` rework candidate in `POST /api/v1/worker/claim` in `apps/control-plane/src/app.ts`, with tests in `apps/control-plane/src/app.test.ts`.
- [ ] 4. Add `@aidevos-open/forge` workspace dependency to `apps/worker/package.json` and `pnpm-lock.yaml`, switch `resolveWorkerSourceRepo()` to async ESM import with `baseCommit` mirror-refresh check, scope S3 upload keys to `(orgId, runId, generation, taskId, leaseEpoch, digest)`, replace private fallback model strings with public defaults, wire `HYDRATE_REGISTRIES` and `extractAgentTokenUsage()`, and update `docker-compose.yml` worker `repo_mirrors` mount.
- [ ] 5. Add unit tests in `apps/worker/src/index.test.ts` and run `pnpm build`, `pnpm typecheck`, and package tests for `evidence`, `forge`, `worker`, and `control-plane`.
