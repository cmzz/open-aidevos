# Proposal: Forge Issue/Comment/Actor/Review Contracts & GitHub/GHE/Gitea Adapters (Wave 7B-2a)

## Why
With `0003_issue_intake.sql` (`issue_intakes`) in place (`029a`), `GitForgeAdapter` needs Forge-agnostic Issue, Comment, Label, Actor Permission, and Review Thread capabilities so `packages/issue-intake` and `apps/control-plane` never couple to Forge-specific HTTP APIs (`AGENTS.md` Rule #4).

## What Changes
- **Contracts (`packages/contracts/src/index.ts`)**:
  - Expand `ForgeCapabilities` with optional booleans `supportsIssueAuthorAssociation?: boolean`, `supportsHeadBoundReviewApproval?: boolean`, and `supportsProtectedLandingProof?: boolean`.
  - Add typed Forge issue/review/actor domain interfaces: `ForgeActor` (`login`, `id?`, `actorType: 'human' | 'app' | 'bot' | 'unknown'`), `ForgeActorAccess` (`login`, `permission: 'admin' | 'maintain' | 'write' | 'triage' | 'read' | 'none' | 'unknown'`, `actorType`), `ForgeIssue`, `ForgeIssueComment`, `ForgeReviewDetail`, `ForgeReviewThread`.
  - Extend `ForgeEvent.type` union with `'issue_opened' | 'issue_labeled' | 'issue_comment_created' | 'review_submitted' | 'review_comment_created'`, and add optional `actor?: ForgeActor`, `payloadSha?: string`, `issueNumber?: string`, `commentId?: string`, `commentBody?: string`, `labelName?: string`, `reviewState?: string`.
  - Add optional methods to `GitForgeAdapter` (tightened to required in Wave 7B-2b once GitLab lands): `readIssue`, `listIssueComments`, `readActorAccess`, `upsertIssueComment`, `setLabels`, `readReview`, `listReviewThreads`, `closeReview`, `markReviewReady`.
- **GitHub / GHE & Gitea Adapters (`packages/forge/src/index.ts`)**:
  - Implement all 9 new `GitForgeAdapter` methods on both `GitHubForgeAdapter` (covers `github` & `ghe`) and `GiteaForgeAdapter`:
    - `upsertIssueComment`: search existing comments for `<!-- aidevos:marker:${markerKey} -->`, `PATCH` in place if found else `POST` with marker (idempotent zero-spam Triage Card).
    - `readActorAccess`: query `/repos/{owner}/{repo}/collaborators/{username}/permission`, normalize permission + `actorType` (never trusting `[bot]` suffixes as privileged).
    - `readIssue`, `listIssueComments`, `setLabels`, `readReview`, `listReviewThreads`, `closeReview`, `markReviewReady` (on Gitea, `markReviewReady` strips leading `Draft: ` prefix via `PATCH`).
  - Upgrade `verifyAndNormalizeWebhook` on GitHub/GHE and Gitea to compute `payloadSha`, extract `actor`, and classify `issues` (`opened` -> `issue_opened`, `labeled` -> `issue_labeled`), `issue_comment` (PR vs Issue disambiguation via `Boolean(payload.issue?.pull_request)` -> `review_comment_created` vs `issue_comment_created`), `pull_request_review` (`review_submitted`), and `pull_request_review_comment` (`review_comment_created`).
- **Contract Tests (`packages/forge/src/index.test.ts`)**:
  - Add unit/contract tests for GitHub/GHE and Gitea covering `upsertIssueComment` (create vs update in place), `readActorAccess` (human maintainer vs bot/read-only), `readIssue`/`listIssueComments`/`setLabels`/`readReview`/`listReviewThreads`/`closeReview`/`markReviewReady`, and issue/comment/review webhook disambiguation.

## Target Paths
- `packages/contracts/src/`
- `packages/forge/src/`

## Acceptance Criteria
- `GitHubForgeAdapter` (GitHub & GHE) and `GiteaForgeAdapter` implement all 9 methods and normalized issue/comment/review webhook events with `actor` and `payloadSha`.
- `upsertIssueComment` updates existing marker comments in place rather than posting duplicates; `issue_comment` on a PR emits `review_comment_created` while on an Issue emits `issue_comment_created`.
- All contracts and forge builds, typechecks, and tests pass cleanly.

## Verification Commands
- `pnpm --filter @aidevos-open/contracts build`
- `pnpm --filter @aidevos-open/forge build`
- `pnpm --filter @aidevos-open/forge typecheck`
- `pnpm --filter @aidevos-open/forge test`
