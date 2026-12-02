# Spec: Issue Intake Schema & Multi-Forge Issue/Review Adapters

### Scenario: `issue_intakes` enforces org RLS and idempotent issue identity
- WHEN `0003_issue_intake.sql` is applied on PostgreSQL 16
- THEN `issue_intakes` has `FORCE ROW LEVEL SECURITY` enabled, rejects duplicate `(org_id, project_id, source_kind, external_issue_id)` inserts, and enforces unique `reserved_change_key` among non-closed intakes.

### Scenario: `runs` enforces mutual exclusion between `implementation` and `spec_authoring`
- WHEN a row is inserted into `runs` with `run_kind = 'spec_authoring'` and `spec_id = NULL` referencing a valid `issue_intake_id`
- THEN the insert succeeds, while inserting `run_kind = 'spec_authoring'` with a non-null `spec_id` or missing `issue_intake_id` fails the table CHECK constraint.

### Scenario: `upsertIssueComment` updates a single idempotent triage card in place
- WHEN `upsertIssueComment` is called twice on the same issue with the same `markerKey` on GitHub, GHE, GitLab, or Gitea
- THEN the first call creates one comment containing the marker and the second call updates that exact comment instead of posting a duplicate reply.

### Scenario: `readActorAccess` resolves live permissions and rejects bot spoofing
- WHEN `verifyAndNormalizeWebhook` and `readActorAccess` process a webhook from a bot or external user without repository write permission
- THEN the normalized actor is typed as `bot` or `human` with `permission` `'read'`/`'none'` and never granted maintainer authorization.

### Scenario: GitHub `issue_comment` webhook cleanly separates Issue comments from PR comments
- WHEN `GitHubForgeAdapter.verifyAndNormalizeWebhook` receives an `issue_comment` payload with `issue.pull_request` present vs absent
- THEN it emits `'review_comment_created'` when `issue.pull_request` is present and `'issue_comment_created'` when absent.
