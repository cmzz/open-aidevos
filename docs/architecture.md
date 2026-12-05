# Architecture

`aidevos-open` is designed around a single verifiable delivery chain:

```text
Repo-Native OpenSpec (openspec/changes/<id>/ in Source Git Repo @ source_sha)
  -> Git Sync / Webhook Discovery & Pre-Flight Linter
  -> PostgreSQL State Machine (33 Tables + RLS)
  -> Isolated Worker & Two-Phase Sandboxes
  -> Signed Evidence (head_sha + diff_sha)
  -> Exact-SHA PR/MR (GitHub / GHE / GitLab / Gitea)
```

## 0. Repo-Native OpenSpec Principle

OpenSpec artifacts cannot be authored accurately in isolation inside a web upload form. Every specification lives in the **source Git repository** (`openspec/changes/<change-id>/`) where engineers and local assistants analyze the real codebase:

1. **Author & Push in Source Repo**: Developers commit `proposal.md`, `design.md`, `tasks.md`, and `specs/*/spec.md` under `openspec/changes/<change-id>/` on a spec branch or default branch.
2. **Discover & Freeze by `source_sha`**: `aidevos-open` syncs `openspec/changes/*` via Git/Forge webhooks or manual refresh, runs the pre-flight linter/sizing check, and freezes a content-addressed `bundle_sha` bound to `source_sha`.
3. **Batch Dispatch & Archive**: Engineers dispatch 1 to N discovered OpenSpecs from the Fleet Console (or via PR label/webhook). Verified implementation PRs link directly back to the source change and archive it upon merge.

## 1. Execution Layer Separation

- **Control Plane (`apps/control-plane`)**: API, OIDC/RBAC auth, OpenSpec ingestion, SOP compiler, DAG scheduler, lease coordinator, trusted PR/MR publisher.
- **Worker (`apps/worker`)**: Claims leased tasks via HTTP, manages bare repo mirrors, provisions ephemeral two-phase sandboxes, collects logs/bundles, and reports terminal status with `lease_epoch` fencing.
- **Sandboxes (`packages/sandbox`)**:
  - `hydrate`: Runs toolchain dependency installation against internal mirrors (`--ignore-scripts`) and produces a digest-pinned snapshot.
  - `agent`: Runs Coding CLI/ACP inside an ephemeral container with `network=gateway-only` and zero Postgres/Docker/Forge credentials.
  - `verifier`: Checks out the read-only candidate bundle inside a `--network=none` container, runs deterministic test/lint/security commands, and recomputes canonical `diff_sha`.

## 2. 21-Table PostgreSQL 16 Schema

The v0.2.0 milestone introduced a 21-table PostgreSQL 16 schema with `FORCE ROW LEVEL SECURITY`, defined across `packages/db/migrations/0001_initial.sql` through `0005_review_comments.sql`:
- The canonical 13-table delivery and intake foundation retains strict `FORCE ROW LEVEL SECURITY`, including `issue_intakes`, `quota_policies`, `resource_locks`, and generation-bound execution state.
- `0004_accounts_and_settings.sql` adds `users`, `user_identities`, `org_memberships`, `sessions`, `api_tokens`, `org_settings`, and `tracker_connections`. Sessions and Personal Access Tokens store SHA-256 digests, tracker connections store secret references, and every organization-owned table retains forced RLS.
- `0005_review_comments.sql` adds generation-bound, line-anchored `review_comments` and upgrades app-role grants after account migrations without weakening row-level security.
- Exact evidence remains immutable: `artifacts_evidence` separates `head_sha` and `diff_sha`, while `audit_events` remains append-only.

### Current 33-Table PostgreSQL 16 Schema (v0.3.1)

The current schema is **33-table PostgreSQL 16 schema**, defined across 10 migrations from `packages/db/migrations/0001_initial.sql` through `0010_v031_hardening.sql`. It expands the prior **32-table PostgreSQL 16 schema with `FORCE ROW LEVEL SECURITY`**, which used 9 migrations through `0009_oidc_pkce_states.sql` in v0.3.0; the earlier **31-table PostgreSQL 16 schema** ended at `0008_delivery_plans.sql`:
- `0006_product_topology.sql` adds Product Topology (`products`, `product_projects`, `product_repo_edges`) for multi-repo product ownership and contract edges.
- `0007_requirement_delivery.sql` adds Immutable Requirement Delivery (`requirements`, `requirement_snapshots`, `requirement_confirmations`, `requirement_defects`, `requirement_comments`) with append-only snapshots and confirmations.
- `0008_delivery_plans.sql` adds Cross-Repo Delivery Plans (`delivery_plans`, `delivery_plan_items`) for ordered, pinned multi-repo execution and immutable lineage.
- `0009_oidc_pkce_states.sql` adds `oidc_pkce_states` for short-lived browser PKCE state without persisting OIDC tokens or client secrets.
- `0010_v031_hardening.sql` adds durable `daily_token_usage`, `oidc_pkce_states.browser_binding_hash`, durable delivery plan pins, and nullable `delivery_plans.initiated_by_user_id`.
- Every organization-owned table, including the product, requirement, and delivery-plan tables, retains `FORCE ROW LEVEL SECURITY`; no schema path weakens organization isolation.

## 3. Multi-Spec -> Multi-PR Concurrency Model

- **Parallel Candidate Execution**: Each run targets an isolated candidate branch `refs/heads/ai-delivery/<org>/<run>/g<generation>`. Multiple specs targeting `main` execute and verify in parallel.
- **Explicit Shared Resource Locks**: Only resources explicitly declared by project policy acquire `resource_locks` in deterministic lexicographical order.
- **Merge Coordination**: Delegates final merge ordering to GitHub Merge Queues or GitLab Merge Trains. When rebase is required, trusted workers create `generation + 1`, re-run verification and approvals, and mark the superseded PR `stale`.
- **Lease Fencing**: Workers claim tasks with `FOR UPDATE SKIP LOCKED` (60s lease, 15s heartbeat). Every heartbeat and completion validates `(org_id, run_id, task_id, generation, lease_epoch, lease_owner)` against DB clock.

## 4. v0.2.0 → v0.3.0 Craft Engineering Console and Accounts

- The bilingual `zh-CN` / `en-US` Craft Engineering Console uses a 4-item primary delivery nav for `/inbox`, `/issues`, `/specs`, and `/runs`, a bespoke geometric `BrandMark`, and a full-page 9-section `/settings/*` System Settings Hub.
- Enterprise Accounts provide `owner` / `maintainer` / `reviewer` / `viewer` RBAC, a Local Setup Wizard, HttpOnly Sessions, and `aid_pat_` Personal Access Tokens. Production behavior remains fail-closed in `AUTH_MODE=oidc`.
- `/inbox` groups Clarifications, Draft Specs, and Code PR Reviews. Code reviews expose `Open Workbench`, `Request Changes (g+1)`, and `Approve & Publish` against exact generation and SHA evidence.

## 5. Human-AI Collaboration Workbench

- `POST /api/v1/projects/:id/issue-intakes` creates grounded issue intake, inline Clarification Q&A is available at `/clarify`, and the OpenSpec Markdown Reader serves exact source files at `/specs/:specId/files`.
- Reviewers place line-anchored `review_comments` directly on candidate diffs. `request-changes` increments the generation and supplies the captured feedback to the next task as `previousFailureFeedback`.
- Every collaboration transition continues to validate `head_sha`, `diff_sha`, `generation`, and attestation before publication.

## 6. Gateway and Kubernetes Delivery

- The Multi-Upstream LLM Gateway exposes `/routes/<routeId>/v1/*` and preserves zero-secret sandbox boundaries for hardened `codex`, `claude-code`, `opencode`, and `internal-cli` execution.
- Unified Helm Chart `0.2.0` & `verify:k8s-smoke` align sandbox images to `node:22-alpine`, render unique manifests, isolate verifier and agent egress with NetworkPolicies, reject raw pod secret literals, and verify non-root `uid=10001`, dropped capabilities, dual sandbox labels, and fail-closed shared-workspace `subPath`.
