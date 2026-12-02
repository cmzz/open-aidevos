# Tasks: 032 Policy-Driven Auto-Triage, Two-Tier FinOps Caps & Jira/Linear Connectors

- [ ] Define `IssueTrackerAdapter` (`jira`, `linear`) and `IssueIntakePolicy` schemas in `packages/contracts/src/index.ts`
- [ ] Implement `WORKFLOW.md` `issue_intake` policy parser and read-only Jira + Linear webhook/REST/GraphQL connectors in `packages/issue-intake/src/` with contract tests
- [ ] Enforce two-tier triage/spec capacity caps and pre-fanout rate limits in `packages/db/src/` and `apps/control-plane/src/`
- [ ] Wire `/api/v1/webhooks/tracker/:trackerKind` ingress and `1 Issue -> N OpenSpecs` lineage queries in `apps/control-plane/src/` and Fleet Console Screen 1 (`apps/web/src/`)
- [ ] Document `IssueTrackerAdapter`, opt-in auto-triage policy, and FinOps guardrails in `docs/adapters.md` and `docs/enterprise.md`
- [ ] Verify with `pnpm build`, `pnpm typecheck`, and `pnpm test`
