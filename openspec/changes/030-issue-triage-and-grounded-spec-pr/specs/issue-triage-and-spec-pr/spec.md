# Spec: Maintainer-Triggered Issue Triage, Grounded Draft Spec PR & Dual-Path Handoff

### Scenario: Unprivileged reporter or bot cannot trigger triage compute
- WHEN an external user without write permission or a `[bot]` actor opens an issue or comments `/aidevos triage`
- THEN `packages/issue-intake` admission fails closed, creates zero runs, and logs an audit event.

### Scenario: Maintainer triage posts one idempotent grounded Triage Card
- WHEN a maintainer with verified write permission adds label `aidevos/triage`
- THEN Control Plane snapshots the bounded issue text, executes read-only `:ro` `investigate` in a zero-secret sandbox, and calls `upsertIssueComment` with a single `<!-- aidevos:marker:triage-issue-<N> -->` card containing `file:line` citations and confidence level.

### Scenario: Low-confidence or duplicate issue halts without drafting a spec
- WHEN `investigate` classifies an issue as `question` / `duplicate` or reports confidence `< HIGH`
- THEN the workflow posts up to 3 clarifying questions on the Triage Card and halts without opening a Draft OpenSpec PR.

### Scenario: Offline Anti-Slop verifier blocks parrot specs and phantom file citations
- WHEN `author_spec` produces a proposal with `>= 70%` overlap with raw issue text, cites a non-existent file at `baseSha`, or modifies any file outside `openspec/changes/issue-<N>-<slug>/**`
- THEN offline `verify_spec` fails closed and blocks Draft OpenSpec PR publication.

### Scenario: Spec PR merge triggers default Spec Discovery and optional `aidevos/auto-impl` dispatch
- WHEN a verified Draft OpenSpec PR is marked ready and merged to `project.defaultBranch` at commit `M`
- THEN Control Plane syncs and freezes `specs(source_sha = M)` into Fleet Console Screen 1 for manual dispatch, and if `aidevos/auto-impl` is present, atomically enqueues one idempotent downstream `implementation` run at `base_sha = M`.
