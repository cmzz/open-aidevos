# Tasks: 029b2 GitLab Issue/Comment/Actor/Review Adapter Parity

- [ ] Implement all 9 Issue/Comment/Label/Actor/Review methods and `issue`/`note`/`merge_request` webhook normalization on `GitLabForgeAdapter` in `packages/forge/src/index.ts`
- [ ] Make all 9 methods required on `GitForgeAdapter` in `packages/contracts/src/index.ts` (ensuring any test doubles in the workspace still compile cleanly)
- [ ] Add GitLab contract tests in `packages/forge/src/index.test.ts` and verify using `proposal.md` commands
