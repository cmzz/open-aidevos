# Tasks: 029a Issue Intake PostgreSQL 13th Table & RLS Repository

- [ ] Add `packages/db/migrations/0003_issue_intake.sql` creating `issue_intakes` (`FORCE ROW LEVEL SECURITY`), extending `runs` (`run_kind`, nullable `spec_id`, `issue_intake_id`), and extending `specs` lineage FKs + `pull_requests` composite unique constraint
- [ ] Implement and export `PgIssueIntakeRepository` in `packages/db/src/issue-intake-repo.ts` and `packages/db/src/index.ts`
- [ ] Update `packages/db/src/schema.test.ts`, add `packages/db/src/issue-intake-repo.test.ts`, and update `PROJECT.md` & `docs/architecture.md` to document the 13-table schema
- [ ] Verify cleanly using `proposal.md` commands
