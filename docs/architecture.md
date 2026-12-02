# Architecture

`aidevos-open` is designed around a single verifiable delivery chain:

```text
Repo-Native OpenSpec (openspec/changes/<id>/ in Source Git Repo @ source_sha)
  -> Git Sync / Webhook Discovery & Pre-Flight Linter
  -> PostgreSQL State Machine (13 Tables + RLS)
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

## 2. Minimal 13-Table PostgreSQL Schema

Defined across `packages/db/migrations/0001_initial.sql` through `0003_issue_intake.sql`:
- Multi-org isolation: `orgs`, `projects`, `quota_policies` (all org-scoped tables enforce Postgres RLS).
- Upstream issue intake: `issue_intakes` (Forge issue / Jira / Linear identity, active change-key reservation, and `FORCE ROW LEVEL SECURITY`).
- Specification & blueprints: `specs`, `workflow_templates`.
- Execution state machine: `runs`, `tasks`, `task_edges`, `resource_locks`; `runs.run_kind` distinguishes `implementation` from `spec_authoring`.
- Tamper-evident delivery truth: `artifacts_evidence` (append-only, `head_sha` and `diff_sha` explicitly separated), `pull_requests` (`intent -> reconciling -> open -> stale -> closed -> merged`), `audit_events` (append-only).
- Issue lineage: frozen `specs` may link all-or-none `issue_intake_id`, `authoring_run_id`, and `authoring_generation` back to the originating intake and exact authoring PR generation.

## 3. Multi-Spec -> Multi-PR Concurrency Model

- **Parallel Candidate Execution**: Each run targets an isolated candidate branch `refs/heads/ai-delivery/<org>/<run>/g<generation>`. Multiple specs targeting `main` execute and verify in parallel.
- **Explicit Shared Resource Locks**: Only resources explicitly declared by project policy acquire `resource_locks` in deterministic lexicographical order.
- **Merge Coordination**: Delegates final merge ordering to GitHub Merge Queues or GitLab Merge Trains. When rebase is required, trusted workers create `generation + 1`, re-run verification and approvals, and mark the superseded PR `stale`.
- **Lease Fencing**: Workers claim tasks with `FOR UPDATE SKIP LOCKED` (60s lease, 15s heartbeat). Every heartbeat and completion validates `(org_id, run_id, task_id, generation, lease_epoch, lease_owner)` against DB clock.
