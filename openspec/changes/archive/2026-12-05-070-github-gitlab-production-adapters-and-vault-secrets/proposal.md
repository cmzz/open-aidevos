# Change 070: GitHub/GitLab Production Adapter Hardening & Vault Secret Resolver

## Context & Problem Statement
External teams connecting `aidevos-open` to real GitHub (`github.com` / GHE) and GitLab repositories encounter three production blockers in `packages/forge`:

1. **GitHub PAT `writeCheck` 403 Failure**: `GitHubForgeAdapter.writeCheck()` posts exclusively to `/repos/:owner/:repo/check-runs`, which GitHub restricts to GitHub App installation tokens. Teams authenticating with classic or fine-grained Personal Access Tokens (`GITHUB_TOKEN`) always receive HTTP `403`, blocking exact-SHA status reporting during publication.
2. **GitLab `readActorAccess` Non-Numeric Lookup Bug**: `GitLabForgeAdapter.readActorAccess()` passes `actorInput.id ?? actorInput.login` directly to `/projects/:id/members/all/:user_id`, even though GitLab's members API requires a numeric user ID (`integer`). Passing a username string fails with `400`/`404`.
3. **Missing `vault://` Secret Resolution & Transient Forge Retry**: `DefaultSecretResolver` only supports `env://` and `file://`, even though the control plane's `SECRET_REF_PATTERN` accepts `vault://` and `kms://`. Additionally, `defaultFetchClient` performs no retry on transient `429`/`502`/`503`/`504` Forge API responses.

## Proposed Changes
1. **GitHub PAT Commit Status Fallback (`packages/forge/src/index.ts`)**:
   - In `GitHubForgeAdapter.writeCheck()`, if `POST /repos/{repo.id}/check-runs` returns HTTP `403`, fall back to `POST /repos/{repo.id}/statuses/{headSha}` using the Commit Statuses API:
     - Map `input.status !== 'completed'` -> `'pending'`, `input.conclusion === 'success'` -> `'success'`, `input.conclusion === 'failure' || input.conclusion === 'cancelled' || input.conclusion === 'timed_out'` -> `'failure'`, otherwise `'error'`.
     - Send `{ state, context: input.name, description: input.summary.slice(0, 140), target_url: input.detailsUrl }`.
     - If the fallback request fails (`status >= 400`), fail closed by throwing an error containing both status codes.
2. **Transient HTTP Retry for Idempotent Requests (`packages/forge/src/index.ts`)**:
   - Export a bounded `createRetryingFetchClient` / `withTransientRetry` helper and use it in `defaultFetchClient` so idempotent `GET`/`PUT`/`DELETE` calls retry up to 3 attempts on HTTP `429`, `502`, `503`, `504` (respecting `Retry-After` capped at 5s) while non-retryable `4xx` responses and `POST`/`PATCH` mutations fail immediately without duplicate side effects.
3. **GitLab Numeric User ID Resolution (`packages/forge/src/index.ts`)**:
   - In `GitLabForgeAdapter.readActorAccess()`, when `actorInput.id` is absent or not strictly numeric (`/^\d+$/`), resolve the user via `GET /users?username=<encoded>` matching exact username (case-insensitive).
   - If no matching user exists, return `{ ...actorInput, permission: 'none' }` (fail-closed) instead of issuing an invalid members request.
   - Otherwise query `/projects/:project/members/all/:numericId` and map `access_level` as before (returning `permission: 'none'` on `404` member-not-found).
4. **HashiCorp Vault KV v2 Secret Resolver (`packages/forge/src/secret-resolver.ts`)**:
   - Extend `DefaultSecretResolver` constructor to accept `(env = process.env, fetchImpl = fetch)` (preserving backwards compatibility).
   - Implement `vault://<mount>/<path>[#<field>]` resolution against Vault KV v2 (`GET ${VAULT_ADDR}/v1/${mount}/data/${secretPath}` with `X-Vault-Token: ${VAULT_TOKEN}` and optional `X-Vault-Namespace: ${VAULT_NAMESPACE}`).
   - Extract `data.data[field]` when `#field` is specified, or `data.data.token ?? data.data.value` when omitted; fail closed if `VAULT_ADDR` or `VAULT_TOKEN` is missing, the URI is malformed, HTTP status >= 400, or the resolved secret is empty.
   - Return a clear fail-closed error for `kms://` references when no KMS provider is configured.
5. **Verification Script & Unit Tests (`scripts/verify-github-adapter-live.mjs`, `packages/forge/src/index.test.ts`, `packages/forge/src/secret-resolver.test.ts`)**:
   - Add `scripts/verify-github-adapter-live.mjs` supporting `--self-check` (offline deterministic verification of GitHub PAT fallback, retry, GitLab lookup, and Vault resolver) and live read-only GitHub probe when `GITHUB_TOKEN` + `GITHUB_TEST_REPO` are set.
   - Add thorough unit tests in `packages/forge/src/index.test.ts` and `packages/forge/src/secret-resolver.test.ts`.

## Target Paths
- `packages/forge/src/index.ts`
- `packages/forge/src/index.test.ts`
- `packages/forge/src/secret-resolver.ts`
- `packages/forge/src/secret-resolver.test.ts`
- `scripts/verify-github-adapter-live.mjs`

## Verification
- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/forge test`
- `node scripts/verify-github-adapter-live.mjs --self-check`

## Acceptance Criteria
- [ ] `GitHubForgeAdapter.writeCheck()` falls back to `POST /repos/:owner/:repo/statuses/:sha` when `/check-runs` returns `403`, maps check status/conclusion deterministically, and throws fail-closed if the fallback also returns `>= 400`.
- [ ] `defaultFetchClient` retries transient `429`/`502`/`503`/`504` responses on idempotent `GET`/`PUT`/`DELETE` requests with bounded backoff and never retries `POST`/`PATCH` or `400`/`401`/`403`/`404`.
- [ ] `GitLabForgeAdapter.readActorAccess()` resolves non-numeric usernames via `/users?username=...` before querying `/projects/:id/members/all/:userId`, returning `permission: 'none'` fail-closed when the user or project member does not exist.
- [ ] `DefaultSecretResolver` resolves `vault://<mount>/<path>[#<field>]` via Vault KV v2 HTTP API using `VAULT_ADDR`, `VAULT_TOKEN`, and optional `VAULT_NAMESPACE`, and fails closed on missing config, non-2xx responses, empty values, or unconfigured `kms://` refs.
- [ ] `pnpm build`, `pnpm typecheck`, `pnpm --filter @aidevos-open/forge test`, and `node scripts/verify-github-adapter-live.mjs --self-check` all pass cleanly.

## Security & Architecture Invariants
- Forge protocol specifics remain strictly confined inside `packages/forge`.
- Secret resolution and actor access checks remain strictly fail-closed; secret values are never logged in error messages.
