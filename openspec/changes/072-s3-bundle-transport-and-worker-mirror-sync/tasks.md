# Tasks for Change 072

- [ ] 1. Implement `pushCandidateBundleBytesExact()` and `pushCandidateBundleFromStoreExact()` with fail-closed SHA-256 digest + HEAD SHA checks in `packages/forge/src/git-push.ts`.
- [ ] 2. Wire optional `bundleResolver` into `GitHubForgeAdapter`, `GitLabForgeAdapter`, and `GiteaForgeAdapter` `pushExact()` in `packages/forge/src/index.ts`.
- [ ] 3. Add `createWorkerObjectStore()`, `uploadCandidateBundle()`, `materializeCandidateBundle()`, and `resolveWorkerSourceRepo()` (with `syncManagedBareMirror` fallback) in `apps/worker/src/index.ts`, wiring them into candidate upload, verify/rework bundle restore, and worker checkouts.
- [ ] 4. Add unit tests in `packages/forge/src/index.test.ts` and `apps/worker/src/index.test.ts` covering `s3://` bundle push/round-trip, fail-closed digest mismatch & missing resolver, and worker-side mirror sync fallback.
- [ ] 5. Verify with `pnpm build`, `pnpm typecheck`, `pnpm --filter @aidevos-open/forge test`, and `pnpm --filter @aidevos-open/worker test`.
