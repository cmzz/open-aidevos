# aidevos-open v0.3.1

**Open-source enterprise AI-native R&D delivery engine**

Compile many deterministic `OpenSpec` contracts into verified, SHA-bound pull requests and merge requests across GitHub, GitHub Enterprise, GitLab, and Gitea. Licensed under [Apache-2.0](LICENSE). Zero commercialization (engineering capacity quotas only), enforced through `quota_policies`.

[![License](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)

## v0.2.0 Release

- **21-table PostgreSQL 16 schema with `FORCE ROW LEVEL SECURITY`**: `0004_accounts_and_settings.sql` + `0005_review_comments.sql` + upgrade app-role grants extend the canonical state store while preserving append-only evidence and strict organization isolation.
- **Bilingual `zh-CN` / `en-US` Craft Engineering Console**: 4-item primary delivery nav `/inbox`, `/issues`, `/specs`, `/runs`, bespoke geometric `BrandMark`, full-page 9-section `/settings/*` System Settings Hub.
- **Enterprise Accounts and RBAC**: `owner` / `maintainer` / `reviewer` / `viewer`, Local Setup Wizard, HttpOnly Sessions, `aid_pat_` Personal Access Tokens, and fail-closed `AUTH_MODE=oidc`.
- **Interactive Human-AI Collaboration Workbench**: `POST /api/v1/projects/:id/issue-intakes`, inline Clarification Q&A `/clarify`, OpenSpec Markdown Reader `/specs/:specId/files`, line-anchored `review_comments`, and `request-changes` feeding `g+1` `previousFailureFeedback`.
- **Multi-Upstream LLM Gateway and Multi-CLI hardening**: `/routes/<routeId>/v1/*` with `codex`, `claude-code`, `opencode`, and `internal-cli`.
- **Unified Helm Chart `0.2.0` & `verify:k8s-smoke`**: aligned `node:22-alpine` sandbox images, isolated Kubernetes network policy, and reproducible `kind` dry-run verification.

## Current Schema (v0.3.1)

The current **33-table PostgreSQL 16 schema** is defined across 10 migrations, `0001_initial.sql` through `0010_v031_hardening.sql`. This expands the prior **32-table PostgreSQL 16 schema**, which used 9 migrations through `0009_oidc_pkce_states.sql` in v0.3.0; the earlier **31-table PostgreSQL 16 schema** ended at `0008_delivery_plans.sql`. Every organization-owned table preserves `FORCE ROW LEVEL SECURITY`.

- `0006_product_topology.sql` adds Product Topology (`products`, `product_projects`, `product_repo_edges`).
- `0007_requirement_delivery.sql` adds Immutable Requirement Delivery (`requirements`, `requirement_snapshots`, `requirement_confirmations`, `requirement_defects`, `requirement_comments`).
- `0008_delivery_plans.sql` adds Cross-Repo Delivery Plans (`delivery_plans`, `delivery_plan_items`).
- `0009_oidc_pkce_states.sql` adds the short-lived `oidc_pkce_states` browser PKCE table without storing OIDC tokens or client secrets.
- `0010_v031_hardening.sql` adds durable `daily_token_usage`, `oidc_pkce_states.browser_binding_hash`, durable delivery plan pins, and nullable `delivery_plans.initiated_by_user_id`.
- All product, requirement, and delivery-plan rows remain protected by strict organization-level `FORCE ROW LEVEL SECURITY`.

## Product tour

![Spec Intake](docs/assets/screen1-spec-intake.png)
*Screen 1 — repo-native OpenSpec intake, linting, and blast-radius review.*

![Parallel Wave Dispatch](docs/assets/screen2-parallel-wave-dispatch.png)
*Screen 2 — parallel wave dispatch with Backend/Model overrides.*

![Evidence Cockpit](docs/assets/screen4-evidence-cockpit.png)
*Screen 4 — live evidence, verifier output, attestation, and publication state.*

![Attested Gitea pull request](docs/assets/gitea-attested-pr.png)
*An exact-SHA attested pull request in the local Gitea demonstration forge.*

The platform keeps specs in the source repository, runs isolated two-phase sandboxes, computes canonical `diff_sha` evidence, and publishes only when `(org_id, run_id, generation, head_sha, diff_sha)` checks pass. Direct Repo-Native OpenSpec intake remains available alongside the upstream Issue-to-OpenSpec path:

```text
Issue (GitHub/GHE/GitLab/Gitea/Jira/Linear) -> Read-only Investigation & Idempotent Triage Card -> Path-locked Draft OpenSpec PR -> 6 Offline Anti-Slop Gates -> Maintainer Merge -> Verified Code PR
```

## Built-in Strategic Command Quality Gates

- **Code Anti-Laziness** runs deterministic offline checks before a candidate can reach review: `MISSING_TARGET_PATH` catches untouched declared paths, `MISSING_TEST_DELTA` requires a test-file delta for production source changes, and `EMPTY_CANDIDATE_DIFF` rejects empty work.
- **Independent Spec Auditor** runs a read-only heterogeneous `cross_review` with per-criterion `criteriaVerdicts` and grounded `file:line` evidence. It audits fail-open pitfalls such as empty-array shortcuts, swallowed exceptions, skipped verification, weak tests, and missing target paths, then drives bounded `g1 -> g2` rework when any criterion fails. Same-CLI model-family separation is supported through independent model routes.

## 6-Domain Fleet Console

The release UI closes the operator loop across **Fleet**, **Review Queue**, **Specs**, **Issues**, **Templates**, and **Capacity & Locks**. Issues expose **Draft Spec PR** links and **1 -> N** Epic Decompose, Templates include the Contract Validator, and Capacity & Locks is backed by live `GET /api/v1/capacity` data for engineering quotas, active runs, queued runs, and resource locks.

## Release Verification

Run the offline signed Gitea `spec_pr_open -> merge -> auto-impl` regression with `pnpm verify:issue-webhook-e2e -- --self-check`. The default command targets a running Compose deployment and checks Control Plane `/healthz`, Gitea health, `GET /api/v1/capacity`, and signed `X-Gitea-Signature` delivery; it reports a clear skip when the live webhook secret is intentionally not supplied.

Run the Kubernetes/Helm contract checks with `pnpm verify:k8s-smoke -- --self-check`. With `kubectl`, `helm`, and an active `kind` cluster, `pnpm verify:k8s-smoke` additionally renders the chart and performs client/server dry-run manifest checks without applying resources.

## 52.4-second local quickstart

The proven Compose path reaches its first demo PR in **52.4 seconds** on a warm development machine. It uses the zero-key `compose-demo` workflow and local Gitea:

```bash
docker compose up -d
# In Fleet Console: Batch Dispatch -> select compose-demo -> launch
open http://127.0.0.1:4100
```

If ports are already occupied, override the host bindings before starting:

```bash
POSTGRES_HOST_PORT=15432 GITEA_HOST_PORT=13000 CONTROL_PLANE_HOST_PORT=14100 docker compose up -d
```

For a source checkout workflow:

```bash
pnpm install
pnpm typecheck
pnpm test
pnpm build
```

See the complete walkthrough in [docs/quickstart.md](docs/quickstart.md) and the security invariants in [SECURITY.md](SECURITY.md).

## Backends and architecture

Coder execution supports `codex`, `claude-code`, `opencode`, `internal-cli`, and `demo`. Select a backend and model per dispatch (including the Screen 2 Backend/Model override); traffic goes through the zero-secret LLM Gateway. Agents receive gateway access only, while independent verifiers run offline with `--network=none` against a read-only candidate bundle.

The v0.1.0 foundation established a canonical 13-table schema with strict organization-level `FORCE ROW LEVEL SECURITY`, including `issue_intakes` and `runs.run_kind` mutual-exclusion constraints. Jira/Linear read-only connectors feed investigation without granting tracker write access, and `aidevos intakes <projectId>` exposes the resulting intake queue from the CLI. v0.2.0 added the account, settings, and line-anchored review model. v0.3.0 established the prior 32-table / 9-migration PostgreSQL state store; v0.3.1 adds the current hardening migration documented in the architecture.

```text
Repo-native OpenSpec -> control plane and scheduler -> isolated worker sandboxes -> canonical SHA evidence and attestation -> exact-SHA Forge PR/MR
Issue (GitHub/GHE/GitLab/Gitea/Jira/Linear) -> Read-only Investigation & Idempotent Triage Card -> Path-locked Draft OpenSpec PR -> 6 Offline Anti-Slop Gates -> Maintainer Merge -> Verified Code PR
```

Production resilience is exercised by 6 live multi-instance fault-injection gates with `pnpm verify:fault-gates-live`.

Read [the architecture](docs/architecture.md), [adapter reference](docs/adapters.md), [enterprise deployment](docs/enterprise.md), and [operations guide](docs/operations.md).

## License

Licensed under the [Apache License 2.0](LICENSE). Contributions require DCO; see [CONTRIBUTING.md](CONTRIBUTING.md).
