# Tasks: 032a WORKFLOW.md Policy, Two-Tier FinOps Guardrails & Jira/Linear Connectors

- [ ] Implement `parseWorkflowIssueIntakePolicy` in `packages/issue-intake/src/workflow-policy.ts`
- [ ] Implement `evaluateTriageCapacityGuard` in `packages/issue-intake/src/finops-guard.ts`
- [ ] Implement `IssueTrackerAdapter`, `JiraIssueTrackerAdapter`, `LinearIssueTrackerAdapter`, and `planEpicSpecDecomposition` in `packages/issue-intake/src/trackers.ts`
- [ ] Re-export all 3 from `packages/issue-intake/src/index.ts`, add tests in `packages/issue-intake/src/policy-trackers.test.ts`, update `docs/adapters.md` & `docs/enterprise.md`, and verify using `proposal.md` commands
