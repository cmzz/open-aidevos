# Change 075a: S3 E2E Pipeline Wiring, Worker Forge Mirror, Lease-Safe Bundle Keys & Vault Fail-Closed

## Context & Problem Statement
Dual-engine Carbon Review of `v0.3.0` (`d711e14..ad569ec`) uncovered 6 interconnected release-blocking wiring and security defects across S3 candidate bundle transport, worker mirror sync, and Vault secret resolution:
1. **ObjectStore Env Mismatch (`packages/evidence/src/object-store.ts`)**: `createObjectStoreFromEnv()` only reads `S3_ENDPOINT`/`S3_BUCKET`/`S3_ACCESS_KEY_ID`/`S3_SECRET_ACCESS_KEY`, ignoring the `OBJECT_STORE_*` env vars injected by Helm and read by `apps/worker`, causing Control Plane in Kubernetes S3 mode to silently fall back to pod-local `FileSystemObjectStore`.
2. **Missing Forge `bundleResolver` (`apps/control-plane/src/app.ts`)**: All four Forge adapters (`github`, `ghe`, `gitlab`, `gitea`) are constructed without passing a digest-verified `bundleResolver`, causing `s3://` PR/MR publication to always fail closed with `Candidate bundle resolver missing`.
3. **Missing `candidateBundleDigest` & Rework Bundle on Claim (`apps/control-plane/src/app.ts`)**: `POST /api/v1/worker/claim` never returns `candidateBundleDigest` (breaking S3 `verify`, `lint_spec`, and `cross_review`) and omits the `g-1` candidate bundle URI/digest on `generation > 1` rework attempts.
4. **Stale-Lease S3 Bundle Overwrite (`apps/worker/src/index.ts`)**: `uploadCandidateBundle()` writes to `bundles/${runId}-g${generation}.bundle`, allowing a stale lease that finishes late to overwrite an accepted candidate bundle's bytes in shared object storage.
5. **Worker Docker Image Missing `@aidevos-open/forge` & Stale Mirror / Read-Only Mount (`apps/worker/package.json`, `pnpm-lock.yaml`, `apps/worker/src/index.ts`, `docker-compose.yml`)**: `@aidevos-open/forge` is absent from `apps/worker/package.json` (so `worker.Dockerfile` never compiles `packages/forge`), `loadManagedBareMirrorSync()` uses `createRequire` on an ESM-only package, `resolveWorkerSourceRepo()` does not refresh a local mirror that lacks the pinned `baseCommit`, and `docker-compose.yml` mounts `repo_mirrors` read-only (`:ro`) on `worker`. Additionally, `apps/worker/src/index.ts` still contains private fallback model strings (`auto/gpt-6.1-sol`, `auto/gpt-5.6-sol`), passes empty `registries: []` to `sandboxProvider.hydrate()`, and omits `tokenUsage` reporting on `/api/v1/worker/complete`.
6. **Vault Fail-Open Fallback & Unscoped Paths (`apps/control-plane/src/app.ts`, `packages/forge/src/secret-resolver.ts`)**: `resolveTokenForProject()` and `resolveProjectToken()` swallow `secretResolver.resolve()` failures with `.catch(() => '')` and silently fall back to global `GITHUB_TOKEN`/`GITLAB_TOKEN`/`GITEA_TOKEN`, and `DefaultSecretResolver.resolveVault()` accepts arbitrary Vault paths without optional prefix allowlist enforcement.

## Proposed Changes
1. **Unified ObjectStore Env Parsing (`packages/evidence/src/object-store.ts`, `packages/evidence/src/object-store.test.ts`)**:
   - Update `createObjectStoreFromEnv(rootFallback, env = process.env)` to support both `OBJECT_STORE_*` (`OBJECT_STORE_ENDPOINT`, `OBJECT_STORE_BUCKET`, `OBJECT_STORE_REGION`, `OBJECT_STORE_ACCESS_KEY`, `OBJECT_STORE_SECRET_KEY`) and legacy `S3_*` (`S3_ENDPOINT`, `S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`) env vars, preferring `OBJECT_STORE_*` when present.
   - When `OBJECT_STORE_MODE === 's3'` and any required S3 parameter is missing, throw fail-closed (`S3 object store mode requires endpoint, bucket, access key, and secret key`) instead of silently falling back to `FileSystemObjectStore`.
   - When `OBJECT_STORE_MODE === 'filesystem'`, always return `FileSystemObjectStore(rootFallback)`.
   - Export a shared parser helper `resolveS3ObjectStoreConfigFromEnv(env)` so `apps/worker` and `apps/control-plane` share one validated configuration contract.
2. **Vault Path Prefix Allowlist & Fail-Closed Resolution (`packages/forge/src/secret-resolver.ts`, `packages/forge/src/index.test.ts`, `apps/control-plane/src/app.ts`)**:
   - In `DefaultSecretResolver.resolveVault()`, canonicalize `${mount}/${secretPath}` and, if `this.env.VAULT_ALLOWED_PATH_PREFIXES` (comma-separated list of allowed `<mount>/<prefix>` entries) is set, fail closed unless the canonical path matches an allowed prefix.
   - In `apps/control-plane/src/app.ts` (`resolveTokenForProject` and `resolveProjectToken`), when `proj.forgeSecretRef` is configured, do **not** catch and fall back to global environment tokens — propagate resolution errors fail-closed (and throw if resolved token is empty). Only read global env tokens when `proj.forgeSecretRef` is unset.
3. **Control-Plane S3 `bundleResolver` & `/api/v1/worker/claim` Wiring (`apps/control-plane/src/app.ts`, `apps/control-plane/src/app.test.ts`)**:
   - Wire `const bundleResolver = (uri: string, expectedSha256?: string) => objectStore.getBytes(uri, expectedSha256);` into all four Forge adapters (`github`, `ghe`, `gitlab`, `gitea`) in `apps/control-plane/src/app.ts`.
   - In `POST /api/v1/worker/claim`, when `candidateEvidence` is absent on `claimed.run.generation > 1`, resolve `prevCandidateEvidence` from `prevEvidence` (`kind === 'candidate'`) and return both `candidateBundleUri: effectiveCandidate?.objectUri ?? null` and `candidateBundleDigest: effectiveCandidate?.objectSha ?? null`.
4. **Worker Forge Dependency, Lease-Safe S3 Keys, Hydrate Registries, Public Fallback Models & Token Usage (`apps/worker/package.json`, `pnpm-lock.yaml`, `apps/worker/src/index.ts`, `apps/worker/src/index.test.ts`, `docker-compose.yml`)**:
   - Add `"@aidevos-open/forge": "workspace:*"` to `apps/worker/package.json` and the matching `link:../../packages/forge` entry under `apps/worker` in `pnpm-lock.yaml`.
   - Replace `createRequire`-based `loadManagedBareMirrorSync()` with async ESM dynamic import (`@aidevos-open/forge` with fallback to `../../../packages/forge/dist/index.js`), making `resolveWorkerSourceRepo()` async and checking `git cat-file -e <baseCommit>^{commit}` when `baseCommit` is provided so a stale local mirror triggers `syncManagedBareMirror()` refresh.
   - Update `uploadCandidateBundle()` to accept optional lease scope (`{ orgId, taskId, leaseEpoch }`) and generate immutable, collision-proof keys: `bundles/${orgId}/${runId}/g${generation}/${taskId}-e${leaseEpoch}-${bundleDigest.slice(0, 16)}.bundle` (preserving backwards-compatible defaults for existing unit callers while passing full lease scope from the worker loop).
   - Update `createWorkerObjectStore()` to use `createObjectStoreFromEnv(config.objectStoreRoot, env)` from `@aidevos-open/evidence` so both services share the exact same validated parser.
   - Replace all hardcoded `'auto/gpt-6.1-sol'` / `'auto/gpt-5.6-sol'` fallbacks in `apps/worker/src/index.ts` with public upstream defaults (`'gpt-5-codex'` / `'claude-sonnet-4-5'`).
   - Parse comma-separated `HYDRATE_REGISTRIES` env var in `apps/worker/src/index.ts` and pass it as `registries` to `sandboxProvider.hydrate()`.
   - Add deterministic `extractAgentTokenUsage(stdout, stderr)` helper in `apps/worker/src/index.ts` that extracts numeric token usage (`totalTokens` / `inputTokens` + `outputTokens` from structured JSON or CLI summary lines when present) and includes `tokenUsage` in `/api/v1/worker/complete` payloads for `investigate`, `cross_review`, and `implement`/`author_spec`.
   - Update `docker-compose.yml` to mount `repo_mirrors:/var/lib/aidevos/mirrors` read-write on `worker` (removing `:ro`).

## Target Paths
- `packages/evidence/src/object-store.ts`
- `packages/evidence/src/object-store.test.ts`
- `packages/forge/src/secret-resolver.ts`
- `packages/forge/src/index.test.ts`
- `apps/control-plane/src/app.ts`
- `apps/control-plane/src/app.test.ts`
- `apps/worker/package.json`
- `pnpm-lock.yaml`
- `apps/worker/src/index.ts`
- `apps/worker/src/index.test.ts`
- `docker-compose.yml`

## Verification
- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/evidence test`
- `pnpm --filter @aidevos-open/forge test`
- `pnpm --filter @aidevos-open/worker test`
- `pnpm --filter @aidevos-open/control-plane test`

## Acceptance Criteria
- [ ] `createObjectStoreFromEnv()` honors `OBJECT_STORE_*` and `S3_*` consistently and throws fail-closed when `OBJECT_STORE_MODE=s3` is missing required credentials/endpoint/bucket.
- [ ] `apps/control-plane/src/app.ts` injects `bundleResolver` into all four Forge adapters and returns both `candidateBundleUri` and `candidateBundleDigest` (including `g-1` candidate on rework) from `POST /api/v1/worker/claim`.
- [ ] `resolveTokenForProject()` and `resolveProjectToken()` fail closed when an explicit `forgeSecretRef` fails to resolve (never falling back to global env tokens), and `DefaultSecretResolver` enforces `VAULT_ALLOWED_PATH_PREFIXES` when configured.
- [ ] `apps/worker/package.json` and `pnpm-lock.yaml` declare `@aidevos-open/forge` (`workspace:*`), `resolveWorkerSourceRepo()` loads `syncManagedBareMirror` via ESM and refreshes stale mirrors missing `baseCommit`, and `docker-compose.yml` mounts `repo_mirrors` writable on `worker`.
- [ ] `uploadCandidateBundle()` writes immutable lease-fenced object keys (`orgId`, `runId`, `generation`, `taskId`, `leaseEpoch`, digest prefix), `apps/worker/src/index.ts` contains zero `auto/gpt-` or `1zheai/` strings, forwards `HYDRATE_REGISTRIES`, and reports parsed `tokenUsage` on `/api/v1/worker/complete`.
- [ ] All verification commands (`pnpm build`, `pnpm typecheck`, and unit tests for `evidence`, `forge`, `worker`, `control-plane`) pass cleanly.

## Security & Architecture Invariants
- Zero-secret sandbox invariant preserved: Vault credentials and mirror sync tokens remain strictly on trusted Control Plane / Worker hosts and never enter sandbox containers.
- Lease-fencing invariant extended to object storage: stale leases cannot overwrite bytes of an accepted candidate bundle.
- Fail-closed verification preserved: missing S3 configuration, missing bundle digests, or failed explicit Vault refs reject loudly instead of silently degrading.
