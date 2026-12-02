# Proposal: GitLab Issue/Comment/Actor/Review Adapter Parity & Required `GitForgeAdapter` Contract (Wave 7B-2b)

## Why
With `GitHubForgeAdapter` (GitHub + GHE) and `GiteaForgeAdapter` now implementing all 9 Issue/Comment/Label/Actor/Review methods (`029b1`), `GitLabForgeAdapter` needs full parity so `packages/issue-intake` and `apps/control-plane` can depend on a single uniform, non-optional `GitForgeAdapter` contract across all four Forges (`AGENTS.md` Rule #4).

## What Changes
- **GitLab Adapter Parity (`packages/forge/src/index.ts`)**:
  - Implement all 9 methods on `GitLabForgeAdapter`:
    - `readIssue` (`GET /api/v4/projects/:id/issues/:iid`)
    - `listIssueComments` (`GET /api/v4/projects/:id/issues/:iid/notes`)
    - `readActorAccess` (`GET /api/v4/projects/:id/members/all/:user_id`, mapping GitLab access levels: `>= 50` -> `'admin'`, `>= 40` -> `'maintain'`, `>= 30` -> `'write'`, `>= 20` -> `'read'`, else `'none'`, and never trusting bot actors as privileged)
    - `upsertIssueComment` (search existing notes for `<!-- aidevos:marker:${markerKey} -->`, `PUT` update in place if found else `POST` with marker)
    - `setLabels` (`PUT /api/v4/projects/:id/issues/:iid` with `labels`)
    - `readReview` (`GET /api/v4/projects/:id/merge_requests/:iid`)
    - `listReviewThreads` (`GET /api/v4/projects/:id/merge_requests/:iid/discussions`)
    - `closeReview` (`PUT /api/v4/projects/:id/merge_requests/:iid` with `state_event: 'close'`)
    - `markReviewReady` (strip leading `Draft: ` / `WIP: ` prefix via `PUT /api/v4/projects/:id/merge_requests/:iid`)
  - Upgrade `GitLabForgeAdapter.verifyAndNormalizeWebhook` to compute `payloadSha`, extract `actor`, and normalize `issue` (`issue_opened` / `issue_labeled`), `note` (`MergeRequest` -> `review_comment_created`, `Issue` -> `issue_comment_created`), and `merge_request` events.
  - Set `supportsIssueAuthorAssociation`, `supportsHeadBoundReviewApproval`, and `supportsProtectedLandingProof` accurately on `GitLabForgeAdapter.capabilities`.
- **Tighten Contract (`packages/contracts/src/index.ts`)**:
  - Make all 9 methods (`readIssue`, `listIssueComments`, `readActorAccess`, `upsertIssueComment`, `setLabels`, `readReview`, `listReviewThreads`, `closeReview`, `markReviewReady`) required (non-optional) on `GitForgeAdapter` (updating any fake/stub test adapters in `packages/forge` if needed).
- **Contract Tests (`packages/forge/src/index.test.ts`)**:
  - Add comprehensive GitLab contract tests covering all 9 methods, access-level normalization (Developer=30, Maintainer=40, Owner=50, Reporter=20, bot), idempotent `upsertIssueComment`, and `issue`/`note`/`merge_request` webhook normalization.

## Target Paths
- `packages/contracts/src/`
- `packages/forge/src/`

## Acceptance Criteria
- All 4 Forge adapters (`GitHub`, `GHE`, `GitLab`, `Gitea`) satisfy the complete non-optional `GitForgeAdapter` interface.
- GitLab contract tests pass cleanly alongside all existing workspace builds and tests.

## Verification Commands
- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/forge test`
