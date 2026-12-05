# Change 072: S3 ObjectStore Candidate Bundle Transport & On-Demand Worker Mirror Sync

## Context & Problem Statement
To run `aidevos-open` across multi-node Kubernetes clusters without requiring a shared POSIX filesystem (`ReadWriteMany` NFS/EFS) between Control Plane and Workers, two tight POSIX couplings must be removed:
1. **Local-Only `file://` Candidate Bundles**: `apps/worker/src/index.ts` always publishes candidate git bundles as `file://${bundle.bundlePath}` and restores/verifies bundles directly from the local filesystem. Similarly, `packages/forge/src/git-push.ts` (`pushCandidateBundleExact`) hard-rejects any non-`file://` URI, preventing `S3CompatibleObjectStore` (`s3://`) bundle transport.
2. **Hard Requirement on Shared `project.localRepoPath`**: `apps/worker/src/index.ts` throws `Project localRepoPath missing for worker checkout` whenever `project.localRepoPath` is absent or not mounted locally, even when `packages/forge`'s `syncManagedBareMirror` can sync a local worker-side bare mirror on demand.

## Proposed Changes
1. **ObjectStore-Backed Bundle Push (`packages/forge/src/git-push.ts`, `packages/forge/src/index.ts`)**:
   - Add `pushCandidateBundleBytesExact()` in `packages/forge/src/git-push.ts`: verifies `sha256(bundleBytes) === expectedBundleDigest` (fail-closed when provided), writes bytes into a private `0700` temp directory, verifies `git rev-parse HEAD === expectedHeadSha`, pushes via `pushGitRefSafely`, and always deletes the temp directory in `finally`.
   - Add `pushCandidateBundleFromStoreExact()` accepting a `bundleResolver?: (uri: string, expectedSha256?: string) => Promise<Buffer>`: uses `bundleResolver` for `s3://` (or any non-`file://` scheme when provided) and falls back to existing `pushCandidateBundleExact()` for `file://`, failing closed if a non-`file://` URI is given without a `bundleResolver`.
   - Extend `GitHubForgeAdapter`, `GitLabForgeAdapter`, and `GiteaForgeAdapter` constructors with an optional `bundleResolver` parameter (preserving 100% backwards compatibility) and use `pushCandidateBundleFromStoreExact()` inside `pushExact()`.
2. **Worker ObjectStore Bundle Transport & On-Demand Mirror Sync (`apps/worker/src/index.ts`)**:
   - Export `createWorkerObjectStore(config, env)` returning `S3CompatibleObjectStore` when S3 env vars (`OBJECT_STORE_ENDPOINT`, `OBJECT_STORE_BUCKET`, `OBJECT_STORE_ACCESS_KEY`, `OBJECT_STORE_SECRET_KEY`) are configured, and `FileSystemObjectStore(config.objectStoreRoot)` otherwise.
   - Export `uploadCandidateBundle(store, runId, generation, bundlePath)` and `materializeCandidateBundle(store, bundleUri, bundleDigest, targetPath)` so Worker tasks upload `.bundle` files through `ObjectStore.putBytes()` (returning `s3://` or `file://` URIs) and materialize/verify `s3://` or `file://` bundles during `verify` and rework-loop candidate restoration.
   - Export `resolveWorkerSourceRepo(input)` in `apps/worker/src/index.ts`: returns `project.localRepoPath` when present on disk; otherwise, when `mirrorRoot` and `project.forgeKind`/`forgeInstance`/`forgeRepoId` are available, synchronizes a worker-local bare mirror via `syncManagedBareMirror(...)` (never exposing any clone token into task sandboxes) and uses that mirror across `investigate`, `implement`, and `repro` checkouts.
3. **Tests (`packages/forge/src/index.test.ts`, `apps/worker/src/index.test.ts`)**:
   - Add tests verifying `pushCandidateBundleBytesExact` and `pushCandidateBundleFromStoreExact` reject digest/HEAD mismatches fail-closed, reject `s3://` without a resolver, and succeed with a mock `s3://` `bundleResolver` in `GitHubForgeAdapter.pushExact()`.
   - Add tests in `apps/worker/src/index.test.ts` covering `createWorkerObjectStore`, `uploadCandidateBundle` / `materializeCandidateBundle` round-trip over an `s3://` mock `ObjectStore`, and `resolveWorkerSourceRepo` falling back to `syncManagedBareMirror` when `localRepoPath` is missing.

## Target Paths
- `packages/forge/src/git-push.ts`
- `packages/forge/src/index.ts`
- `packages/forge/src/index.test.ts`
- `apps/worker/src/index.ts`
- `apps/worker/src/index.test.ts`

## Verification
- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/forge test`
- `pnpm --filter @aidevos-open/worker test`

## Acceptance Criteria
- [ ] `pushCandidateBundleBytesExact()` verifies bundle SHA-256 digest and unpacked `HEAD` SHA fail-closed before pushing and removes temporary files in `finally`.
- [ ] `GitHubForgeAdapter`, `GitLabForgeAdapter`, and `GiteaForgeAdapter` support `s3://` candidate bundles via an optional `bundleResolver` while remaining backwards-compatible for `file://` bundles and failing closed if `s3://` has no resolver.
- [ ] `apps/worker/src/index.ts` uploads and materializes candidate bundles through `ObjectStore` (`S3CompatibleObjectStore` when S3 env vars are set, `FileSystemObjectStore` otherwise) with exact SHA-256 verification.
- [ ] `resolveWorkerSourceRepo()` falls back to `syncManagedBareMirror()` when `project.localRepoPath` is absent on the worker node without leaking any credentials into task sandboxes.
- [ ] `pnpm build`, `pnpm typecheck`, `pnpm --filter @aidevos-open/forge test`, and `pnpm --filter @aidevos-open/worker test` all pass cleanly.

## Security & Architecture Invariants
- Zero-secret sandbox invariant preserved: any optional worker mirror sync happens strictly on the trusted worker host via `GIT_ASKPASS` (cleaned up immediately) and never enters sandbox containers or `.git/config`.
- Fail-closed exact-SHA verification enforced on both bundle SHA-256 digest and unpacked commit `HEAD` SHA before any Forge push or verifier execution.
