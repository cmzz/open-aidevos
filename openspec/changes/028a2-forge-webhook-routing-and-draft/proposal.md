# Proposal: Forge Header Webhook Routing, Deterministic Keys & Gitea Draft Support (Wave 7A-1b)

## Why
Before upstream Issue and Comment webhooks are admitted (`029`–`032`), `packages/forge/src/index.ts` has four gaps:
1. `GitHubForgeAdapter` and `GiteaForgeAdapter` ignore `x-github-event` / `x-gitea-event` headers, misclassifying PR review and comment payloads as `review_updated`.
2. Missing delivery headers fall back to `crypto.randomUUID()`, breaking replay deduplication.
3. `ForgeHttpClient.request` omits `'DELETE'`.
4. `GiteaForgeAdapter.upsertReview` ignores `intent.draft`.

## What Changes
- **Header-Based Webhook Routing (`packages/forge/src/index.ts`)**: Route webhooks strictly by `x-github-event` (GitHub/GHE), `object_kind` (GitLab), and `x-gitea-event` (Gitea) so `pull_request_review`, `pull_request_review_comment`, and `issue_comment` are never misclassified as `review_updated`.
- **Deterministic Delivery Keys (`packages/forge/src/index.ts`)**: When `x-github-delivery`, `x-gitea-delivery`, or `x-gitlab-event-uuid` is absent, compute `sha256(forgeKind + ':' + repoId + ':' + eventHeader + ':' + rawBody)`.
- **HTTP `'DELETE'` & Gitea `Draft: ` (`packages/forge/src/index.ts`)**: Add `'DELETE'` to `ForgeHttpClient` request methods, and prepend `Draft: ` to Gitea PR titles in `GiteaForgeAdapter.upsertReview` when `intent.draft === true` (without double-prefixing if already starting with `Draft: `).
- **Unit Tests (`packages/forge/src/index.test.ts`)**: Add tests covering header routing, exact deterministic fallback delivery keys across forge families, `'DELETE'` method typing, and both Gitea draft-title cases.

## Target Paths
- `packages/forge/src/`

## Acceptance Criteria
- GitHub, GitLab, and Gitea webhook normalizers classify events strictly by event headers and generate deterministic SHA-256 fallback delivery IDs.
- `ForgeHttpClient` supports `'DELETE'`; `GiteaForgeAdapter` prefixes `Draft: ` once when `intent.draft === true`.
- All tests in `packages/forge` pass cleanly.

## Verification Commands
- `pnpm --filter @aidevos-open/contracts build`
- `pnpm --filter @aidevos-open/forge build`
- `pnpm --filter @aidevos-open/forge typecheck`
- `pnpm --filter @aidevos-open/forge test`
