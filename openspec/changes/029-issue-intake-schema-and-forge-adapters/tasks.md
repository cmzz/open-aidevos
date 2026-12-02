# Tasks: 029 Issue Intake Schema & Multi-Forge Issue/Review Adapters

- [ ] Define `ForgeIssue`, `ForgeComment`, `ForgeActorAccess`, `ForgeReviewDetail`, `ForgeReviewThread`, expanded `ForgeCapabilities`, expanded `ForgeEvent`, and `IssueIntakeRecord` schemas/interfaces in `packages/contracts/src/index.ts`
- [ ] Add `packages/db/migrations/0003_issue_intake.sql` creating `issue_intakes` (`FORCE RLS`), typed `runs`, and `specs` lineage FKs, and update `packages/db/src/schema.test.ts`
- [ ] Implement `PgIssueIntakeRepository` and unit/contract tests in `packages/db/src/issue-intake-repo.ts`
- [ ] Implement `readIssue`, `listIssueComments`, `readActorAccess`, `upsertIssueComment`, `setLabels`, `readReview`, `listReviewThreads`, `closeReview`, `markReviewReady`, and issue/comment/review webhook normalization across GitHub, GHE, GitLab, and Gitea in `packages/forge/src/index.ts` with contract tests
- [ ] Update `PROJECT.md` and `docs/architecture.md` to document the 13-table schema (`issue_intakes` + `FORCE RLS`) and Issue->Spec->Impl lineage
- [ ] Verify with `pnpm build`, `pnpm typecheck`, and `pnpm test`
