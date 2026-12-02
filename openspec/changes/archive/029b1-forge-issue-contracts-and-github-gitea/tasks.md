# Tasks: 029b1 Forge Issue/Comment/Actor/Review Contracts & GitHub/GHE/Gitea Adapters

- [ ] Extend `ForgeCapabilities`, `ForgeEvent`, and `GitForgeAdapter` with typed Issue/Comment/Actor/Review interfaces and methods in `packages/contracts/src/index.ts`
- [ ] Implement `readIssue`, `listIssueComments`, `readActorAccess`, `upsertIssueComment`, `setLabels`, `readReview`, `listReviewThreads`, `closeReview`, `markReviewReady`, and issue/comment/review webhook normalization on `GitHubForgeAdapter` and `GiteaForgeAdapter` in `packages/forge/src/index.ts`
- [ ] Add contract tests in `packages/forge/src/index.test.ts` and verify using `proposal.md` commands
