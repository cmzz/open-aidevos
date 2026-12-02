# Proposal: Policy-Driven Auto-Triage, Two-Tier FinOps Caps & Read-Only Jira/Linear Connectors

## Why
Once maintainer-triggered triage and interactive spec refinement (`028`–`031`) are proven on real repositories, mature enterprise and open-source teams need:
1. Optional, strictly bounded **in-repo `WORKFLOW.md` auto-triage** (posting low-cost read-only Triage Cards on newly opened issues when opted in, while NEVER auto-opening Spec PRs without maintainer authorization).
2. Explicit **two-tier FinOps engineering budget caps** (`quota_policies` + per-issue triage vs spec-authoring caps) and pre-fanout ingress rate limits to prevent denial-of-wallet on active repos.
3. Read-only **Jira** and **Linear** issue-tracker connectors feeding the existing `issue_intakes(source_kind)` table — honoring `PROJECT.md` non-goals (Jira/Linear remain the issue system of record; Git remains the sole OpenSpec single source of truth) and supporting **`1 Epic/Issue -> N OpenSpecs`** decomposition lineage.

## What Changes
- **In-Repo `WORKFLOW.md` Issue-Intake Policy Parser (`packages/issue-intake`)**:
  - Parse optional `issue_intake` configuration section from repo-native `WORKFLOW.md` (opt-in `auto_triage_on_open: false` by default, allowed trigger labels, slash command prefix, trusted `verificationCommands` allowlist, per-issue Tier-1 triage token cap and Tier-2 spec token cap, daily triage run cap).
- **Two-Tier Engineering Capacity & Pre-Fanout Rate Guardrails (`packages/db` + `apps/control-plane`)**:
  - Enforce daily/org triage run ceilings and token/cost safety limits via `quota_policies` (pure engineering capacity limits, zero billing/commercialization) plus per-installation/per-repo pre-fanout ingress throttling.
- **Read-Only External Issue Tracker Adapter Contract (`packages/contracts` + `packages/issue-intake`)**:
  - Define pluggable `IssueTrackerAdapter` (`kind: 'jira' | 'linear'`, `verifyWebhook`, `readIssue`, `postStatusLink`) strictly separated from `GitForgeAdapter`.
  - Implement read-only **Jira** (webhook + REST read + status link comment) and **Linear** (webhook + GraphQL read + status link comment) connectors writing into `issue_intakes(source_kind = 'jira' | 'linear')`, with all OpenSpec drafts still published repo-natively via `GitForgeAdapter` into Git.
- **`1 Issue -> N OpenSpecs` Decomposition Lineage**:
  - Allow an intake (e.g., a large feature or Jira/Linear Epic) to link multiple frozen `specs` rows via `specs.issue_intake_id` and surface multi-spec wave dispatch directly from Fleet Console Screen 1 ("Issue Pipeline").
- **Enterprise & Adapter Documentation (`docs/adapters.md`, `docs/enterprise.md`)**:
  - Document `IssueTrackerAdapter`, `WORKFLOW.md` opt-in auto-triage guardrails, and two-tier FinOps quota configuration.

## Blueprint & Benchmark Heritage
- Absorbs **OpenAI Symphony** (`WORKFLOW.md` in-repo tracker policy + host-side credential seclusion) and **Linear for Agents** while preserving `aidevos-open`'s Apache-2.0, multi-forge, repo-native OpenSpec SSOT boundaries.

## Explicit Non-Goals
- Does NOT turn `aidevos-open` into an issue tracker or replace Jira/Linear (`PROJECT.md` §1 Non-Goals).
- Does NOT introduce SaaS billing, tenant invoicing, or commercialization fields into `quota_policies` (`AGENTS.md` Rule #1).
- NEVER auto-opens Spec PRs or auto-dispatches Impl runs solely from `issues.opened` without explicit maintainer opt-in.

## Target Paths
- `packages/contracts/src/`
- `packages/issue-intake/src/`
- `packages/db/src/`
- `apps/control-plane/src/`
- `apps/web/src/`
- `docs/adapters.md`
- `docs/enterprise.md`

## Acceptance Criteria
- Opt-in `WORKFLOW.md` auto-triage executes strictly Tier-1 read-only triage cards within configured daily/token caps and never auto-opens Spec PRs without maintainer consent.
- Pre-fanout rate limits and `quota_policies` reject excess triage bursts fail-closed before calling Forge read APIs or spawning sandboxes.
- Jira and Linear webhooks verify signatures fail-closed, ingest into `issue_intakes(source_kind)` idempotently, and publish resulting OpenSpec drafts strictly via `GitForgeAdapter` in Git.
- A single `issue_intake` can link multiple frozen `specs` (`1 -> N`) and display combined Spec/Impl progress in Fleet Console Screen 1.

## Verification Commands
- `pnpm build`
- `pnpm typecheck`
- `pnpm test`
