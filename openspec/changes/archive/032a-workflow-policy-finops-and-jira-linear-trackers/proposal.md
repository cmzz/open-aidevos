# Proposal: `WORKFLOW.md` Auto-Triage Policy, Two-Tier FinOps Capacity Guardrails & Read-Only Jira/Linear Trackers (Wave 9-1)

## Why
To complete the enterprise upstream `Issue -> OpenSpec -> Impl` domain layer (`032`), `@aidevos-open/issue-intake` needs:
1. A deterministic repo-native `WORKFLOW.md` `issue_intake` policy parser (opt-in `autoTriageOnOpen: false` by default, NEVER auto-opening Spec PRs on `issues.opened`).
2. Two-tier engineering capacity & pre-fanout ingress rate guardrails (strictly engineering capacity limits — zero commercialization/billing).
3. Pluggable read-only **Jira** and **Linear** `IssueTrackerAdapter` connectors strictly separated from `GitForgeAdapter`, plus `1 Issue -> N OpenSpecs` decomposition planning, documented in `docs/adapters.md` & `docs/enterprise.md`.

## What Changes
- **In-Repo `WORKFLOW.md` Policy Parser (`packages/issue-intake/src/workflow-policy.ts`)**:
  - Export `parseWorkflowIssueIntakePolicy(markdown: string): WorkflowIssueIntakePolicy` parsing an optional `issue_intake` section/fenced block with safe defaults: `autoTriageOnOpen: false`, `autoOpenSpecPrOnIssueOpen: false` (always forced `false`!), `allowedTriggerLabels`, `commandPrefix: '/aidevos'`, `trustedVerificationCommandPrefixes`, `tier1TriageTokenCap`, `tier2SpecTokenCap`, `dailyTriageRunCap`, `maxRequestsPerMinute`.
- **Two-Tier Engineering Capacity & Pre-Fanout Rate Guard (`packages/issue-intake/src/finops-guard.ts`)**:
  - Export `evaluateTriageCapacityGuard(input)` enforcing daily triage run ceilings, Tier-1 triage vs Tier-2 spec token caps, and sliding-window pre-fanout ingress rate limits (returning `{ allowed, reason, retryAfterSeconds? }`, fail-closed on budget/rate exhaustion).
- **Read-Only Jira & Linear Connectors + `1 -> N` Decomposition (`packages/issue-intake/src/trackers.ts`)**:
  - Export `IssueTrackerAdapter` interface (`kind: 'jira' | 'linear'`, `verifyWebhook`, `readIssue`, `postStatusLink`), `JiraIssueTrackerAdapter` (HMAC-SHA256 webhook signature verify + REST `/rest/api/3/issue/:key` read + status link comment), `LinearIssueTrackerAdapter` (HMAC-SHA256 `linear-signature` verify + GraphQL issue read + status link comment), and `planEpicSpecDecomposition(input)` producing deterministic `1 Issue -> N OpenSpecs` child `reservedChangeKey` entries (deduplicated, canonical `<= 63` chars, capped `<= 10` child specs).
- **Exports, Tests & Docs (`packages/issue-intake/src/index.ts`, `packages/issue-intake/src/policy-trackers.test.ts`, `docs/adapters.md`, `docs/enterprise.md`)**:
  - Re-export `workflow-policy.ts`, `finops-guard.ts`, and `trackers.ts` from `packages/issue-intake/src/index.ts`.
  - Add comprehensive Vitest unit tests in `packages/issue-intake/src/policy-trackers.test.ts`.
  - Document `IssueTrackerAdapter` (Jira/Linear read-only connectors), `WORKFLOW.md` opt-in auto-triage guardrails, and two-tier engineering FinOps capacity caps in `docs/adapters.md` and `docs/enterprise.md` (zero commercialization language).

## Target Paths
- `packages/issue-intake/src/workflow-policy.ts`
- `packages/issue-intake/src/finops-guard.ts`
- `packages/issue-intake/src/trackers.ts`
- `packages/issue-intake/src/index.ts`
- `packages/issue-intake/src/policy-trackers.test.ts`
- `docs/adapters.md`
- `docs/enterprise.md`

## Acceptance Criteria
- `parseWorkflowIssueIntakePolicy` defaults `autoTriageOnOpen: false` and ALWAYS forces `autoOpenSpecPrOnIssueOpen: false`.
- `evaluateTriageCapacityGuard` fails closed on daily triage run exhaustion, Tier-1/Tier-2 token cap overruns, and pre-fanout rate bursts.
- `JiraIssueTrackerAdapter` and `LinearIssueTrackerAdapter` verify webhook HMAC signatures fail-closed, read normalized issues, post status links, and pass contract tests; `planEpicSpecDecomposition` produces valid canonical `1 -> N` child change keys.
- `docs/adapters.md` and `docs/enterprise.md` document these capabilities cleanly while passing `docs-guard.test.ts`.

## Verification Commands
- `pnpm build`
- `pnpm --filter @aidevos-open/issue-intake typecheck`
- `pnpm --filter @aidevos-open/issue-intake test`
- `pnpm --filter @aidevos-open/openspec test`
