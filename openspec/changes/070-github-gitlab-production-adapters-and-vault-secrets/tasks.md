# Tasks for Change 070

- [ ] 1. Implement GitHub PAT Commit Statuses fallback in `GitHubForgeAdapter.writeCheck()` inside `packages/forge/src/index.ts` when `/check-runs` returns HTTP `403`, preserving fail-closed error handling if fallback fails.
- [ ] 2. Add bounded transient retry handling (`429`, `502`, `503`, `504` on idempotent `GET`/`PUT`/`DELETE` requests) to `packages/forge/src/index.ts` (`createRetryingFetchClient` / `defaultFetchClient`).
- [ ] 3. Fix `GitLabForgeAdapter.readActorAccess()` in `packages/forge/src/index.ts` to resolve non-numeric usernames via `GET /users?username=...` before querying `/projects/:id/members/all/:userId`, returning `permission: 'none'` fail-closed when user or membership is not found.
- [ ] 4. Implement HashiCorp Vault KV v2 HTTP resolution for `vault://<mount>/<path>[#<field>]` and explicit fail-closed `kms://` diagnostics in `packages/forge/src/secret-resolver.ts`.
- [ ] 5. Add unit tests in `packages/forge/src/index.test.ts` and `packages/forge/src/secret-resolver.test.ts` covering GitHub PAT fallback, transient retry boundaries, GitLab username resolution, and Vault KV v2 secret resolution.
- [ ] 6. Add `scripts/verify-github-adapter-live.mjs` supporting `--self-check` and optional live read-only GitHub verification.
- [ ] 7. Verify with `pnpm build`, `pnpm typecheck`, `pnpm --filter @aidevos-open/forge test`, and `node scripts/verify-github-adapter-live.mjs --self-check`.
