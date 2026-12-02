# Design: Policy-Driven Auto-Triage, FinOps Guardrails & Jira/Linear Connectors

## 1. Opt-In `WORKFLOW.md` Issue Policy
- Parse a structured YAML/Markdown policy block in `WORKFLOW.md` pinned to `baseSha`:
  - `autoTriageOnOpen`: boolean (hard default `false`). Even when `true`, only Tier-1 read-only `investigate` + Triage Card is permitted; Stage B (`author_spec` / Draft Spec PR) still requires explicit maintainer label or slash command.
  - `trustedVerificationCommands`: allowlist of command prefixes validated by `028`/`030`.
  - `triageBudget`: `{ maxDailyRuns, maxInputTokens, maxOutputTokens }` and `specBudget`: `{ maxInputTokens, maxOutputTokens }` enforced by the corporate LLM gateway & `quota_policies`.

## 2. Pluggable Read-Only `IssueTrackerAdapter`
- Keep external trackers cleanly outside `GitForgeAdapter`:
  - `IssueTrackerAdapter`: `kind: 'jira' | 'linear'`, `verifyAndNormalizeWebhook(raw)`, `readIssue(ref)`, `postStatusLink(ref, markerKey, body)`.
  - Credentials stay strictly inside the trusted Control Plane (`SecretResolver`); zero Jira/Linear tokens ever enter worker containers.
  - All external issues persist into `issue_intakes(source_kind = 'jira' | 'linear', external_issue_id)` mapped to a registered `projects(org_id, id)` Forge repository, where OpenSpec PRs and Impl PRs execute identically to Forge-native issues.

## 3. `1 Issue -> N OpenSpecs` Lineage
- `specs.issue_intake_id` (introduced in `029`) is a many-to-one FK (`N specs -> 1 issue_intake`), so an intake authoring multiple `openspec/changes/<key-1>/` ... `openspec/changes/<key-N>/` directories cleanly binds every resulting frozen spec and downstream batch wave back to the originating Issue/Epic.
