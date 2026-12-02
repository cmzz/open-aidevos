# Spec: Policy-Driven Auto-Triage, Two-Tier FinOps Caps & Jira/Linear Connectors

### Scenario: Opt-in auto-triage posts only a bounded Triage Card and never opens Spec PRs automatically
- WHEN a repository opts in via `WORKFLOW.md` (`autoTriageOnOpen: true`) and a new issue is opened within daily quota
- THEN Control Plane runs only Tier-1 read-only investigation and posts a single Triage Card without authoring or opening a Draft Spec PR.

### Scenario: Pre-fanout rate limit and daily triage cap fail closed
- WHEN incoming issue webhook volume exceeds the configured pre-fanout rate limit or `quota_policies` daily triage cap
- THEN Control Plane rejects excess triage work fail-closed before issuing Forge read API calls or spawning sandboxes.

### Scenario: Jira and Linear connectors ingest read-only issues into `issue_intakes` and author Repo-Native OpenSpecs in Git
- WHEN a signed Jira or Linear webhook triggers intake for a mapped repository
- THEN Control Plane upserts `issue_intakes(source_kind = 'jira' | 'linear')`, executes zero-secret investigation, publishes the Draft OpenSpec PR to the mapped Git Forge repository, and posts a back-link comment on the Jira/Linear ticket.

### Scenario: One Epic/Issue links cleanly to N frozen OpenSpecs
- WHEN an intake decomposes into multiple `openspec/changes/*` directories merged to the default branch
- THEN all resulting `specs` rows reference the same `issue_intake_id` and appear grouped in Fleet Console Screen 1 for wave dispatch.
