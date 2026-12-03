# Changelog

All notable changes to `aidevos-open` are documented in this file. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and releases follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.2.0] - 2026-12-03

The v0.2.0 release completes the Kubernetes smoke, inbox collaboration, account, and documentation milestone.

### Added

- A **21-table PostgreSQL 16 schema with `FORCE ROW LEVEL SECURITY`**: `0004_accounts_and_settings.sql` + `0005_review_comments.sql` + upgrade app-role grants add accounts, sessions, personal access tokens, RBAC, settings, tracker secret references, and generation-bound review comments without weakening organization isolation.
- A bilingual `zh-CN` / `en-US` Craft Engineering Console with 4-item primary delivery nav `/inbox`, `/issues`, `/specs`, `/runs`, bespoke geometric `BrandMark`, and a full-page 9-section `/settings/*` System Settings Hub.
- Enterprise Accounts and RBAC (`owner` / `maintainer` / `reviewer` / `viewer`), Local Setup Wizard, HttpOnly Sessions, `aid_pat_` Personal Access Tokens, and fail-closed `AUTH_MODE=oidc`.
- An Interactive Human-AI Collaboration Workbench covering `POST /api/v1/projects/:id/issue-intakes`, inline Clarification Q&A `/clarify`, the OpenSpec Markdown Reader `/specs/:specId/files`, line-anchored `review_comments`, and `request-changes` feedback that feeds `g+1` `previousFailureFeedback`.
- A Multi-Upstream LLM Gateway at `/routes/<routeId>/v1/*` plus Multi-CLI hardening for `codex`, `claude-code`, `opencode`, and `internal-cli`.
- A Unified Helm Chart `0.2.0` & `verify:k8s-smoke` command with aligned `node:22-alpine` sandbox images, dual sandbox labels, non-root `uid=10001`, dropped capabilities, fail-closed shared-workspace `subPath`, isolated NetworkPolicy egress, and zero raw secrets in pod specs.
- Cohesive `/inbox` Code PR Reviews actions: `Open Workbench`, `Request Changes (g+1)`, and `Approve & Publish` bound to exact generation and SHA evidence.

### Security

- Preserved fail-closed `head_sha`, `diff_sha`, `generation`, and attestation verification, zero-secret task sandboxes, and production `AUTH_MODE=oidc` behavior across the expanded account and collaboration surface.

### Verification

- Added `pnpm verify:k8s-smoke -- --self-check` for chart, values, rendered-manifest, NetworkPolicy, secret-literal, and `KubernetesSandboxProvider` invariant checks; live mode uses `kind` plus `kubectl` and `helm` client/server dry runs.

## [0.1.0] - 2026-12-02

### Added

- Repo-Native OpenSpec intake with source-repository discovery, linting, sizing, overlap analysis, generation-aware execution, and archive synchronization.
- A canonical **13-table** PostgreSQL state store with strict organization-level `FORCE ROW LEVEL SECURITY`, append-only evidence and audit records, engineering capacity quotas, resource locks, and fenced task leases. The upstream `issue_intakes` table enforces unique issue identity and active `reserved_change_key` isolation, while `runs.run_kind` mutual-exclusion constraints separate implementation runs from spec-authoring runs.
- Parallel OpenSpec execution across GitHub, GitHub Enterprise, GitLab, and Gitea through the shared `GitForgeAdapter`, with exact-SHA pull request and merge request publication.
- Multi-forge Issue/Comment/Actor/Review adapters across GitHub, GHE, GitLab, and Gitea.
- The upstream Issue-to-OpenSpec lifecycle through `@aidevos-open/issue-intake`, worker `investigate` / `author_spec` / `lint_spec` roles, Control Plane `post_triage` & `publish_spec_pr` system actions, 6 deterministic offline Anti-Slop gates, interactive `/aidevos clarify-ok` & `/aidevos revise` supersession, landing-proof verification, Jira/Linear read-only connectors, and `1 -> N` Epic decomposition.
- Two-phase sandbox execution with dependency hydration, isolated coding agents, and read-only offline verification across Docker Compose, Kubernetes, and Kata deployment paths.
- Zero-secret agent access through the LLM Gateway, with `codex`, `claude-code`, `opencode`, `internal-cli`, and `demo` coder backends and per-dispatch backend/model selection.
- SHA-bound evidence and attestation covering `org_id`, `run_id`, `generation`, `head_sha`, and `diff_sha`, with fail-closed release eligibility and publication checks.
- The four-screen Fleet Console for Spec Intake, Batch Dispatch, Fleet Tower, and the PR Evidence Cockpit, including the Screen 1 `Issue Pipeline` view, `SPEC`/`IMPL` badges, a collapsible `Investigation Report`, live SSE events, and bounded sandbox progress logs.
- Operator tooling through `pnpm cli`, the `aidevos intakes <projectId>` CLI subcommand, Prometheus metrics, publishing reconciliation, 6 live multi-instance fault-injection gates, and live multi-instance verification commands.

### Wave 10–12 Release Readiness

- Wave 10 (`045`–`046`) added deterministic Code Anti-Laziness gates (`MISSING_TARGET_PATH`, `MISSING_TEST_DELTA`) and the Independent Spec Auditor `cross_review`, including per-criterion `criteriaVerdicts`, fail-open pitfall auditing, grounded evidence, and same-CLI heterogeneous model support.
- Wave 11 (`047a`–`047b`) added live `GET /api/v1/capacity` engineering-capacity observability and closed the 6-domain Fleet Console: Fleet, Review Queue, Specs, Issues with Draft Spec PR and `1 -> N` Epic Decompose, Templates Contract Validator, and Capacity & Locks.
- Wave 12 (`048`) added the signed Gitea `spec_pr_open -> merge -> auto-impl` E2E regression `pnpm verify:issue-webhook-e2e`, including offline `--self-check` coverage for fail-closed mismatched SHA rejection and verified Landing Proof dispatch, plus this Phase E documentation sync.

### Security

- Enforced zero-secret task sandboxes, offline read-only verification, organization-level RLS, OIDC production authentication, and HMAC or KMS-backed attestation boundaries.

### Self-Bootstrapped Milestones

- `019`: Added the enterprise security policy, corrected the Compose quickstart, and introduced documentation regression coverage.
- `020`: Polished Fleet Console badges, sanitized ANSI verification output, and added copy controls for generated files and evidence SHAs.
- `021`: Added worker-authenticated sandbox log ingestion, bounded run-log retrieval, SSE publication, and clean verifier output.
- `022`: Added the live sandbox progress timeline, stale evidence reset, and optional archived-spec filtering.
- `023`: Added automatic archived-spec synchronization and lifecycle cleanup after repository re-sync.
- `024`: Refreshed the open-source README and adapter, enterprise, and operations documentation for `v0.1.0`.
- `025`: Improved worker rolling-restart resilience, unwrapped SSE log envelopes, and completed archive-sync integration coverage.
- `026`: Scoped OpenSpec verification-command extraction to the declared verification section.
- `027`: Added CLI run-status and live sandbox-log commands.
- `028`: Built Issue intake kernel prerequisites and hardened sandbox/OpenSpec execution boundaries.
- `029`: Added `issue_intakes` as the 13th RLS-protected table and landed multi-forge Issue/Comment/Actor/Review adapters.
- `030`: Landed triage cards, grounded Draft OpenSpec PRs, 6 Anti-Slop gates, worker issue roles, and the `Issue Pipeline` UI.
- `031`: Added interactive clarification and revision supersession plus landing-proof verification.
- `032`: Added policy-bounded auto-triage, Jira/Linear read-only connectors, and `1 -> N` Epic decomposition.
- `033`: Published community templates and refreshed the `v0.1.0` changelog and launch documentation.
- `034`: Enabled worker incremental rework from the previous generation.
- `035`: Polished live Fleet Console stage and log presentation.
- `036`: Added worker environment timeout-floor overrides.
- `037`: Preserved node verification commands in generated OpenSpecs.
- `038`: Implemented and wired the Draft OpenSpec authoring lifecycle through the Control Plane.
- `039`: Corrected issue-role hydration ordering and skip behavior.
- `040`: Hardened triage JSON extraction and prompt contracts for coding CLI output.
- `041`: Fixed containerized Codex read-only execution when nested `bwrap` sandboxing is unavailable.
- `042`: Removed NUL bytes from lint-spec output before PostgreSQL `JSONB` persistence.
- `043`: Blocked echoed prompt placeholder SHAs and standardized build-first verification ordering.
- `issue-41`: Delivered the first live end-to-end `Issue -> Draft OpenSpec PR -> Verified Code PR` loop from `issue-41` through Draft OpenSpec PR `#43` to verified implementation PR `#44`.
