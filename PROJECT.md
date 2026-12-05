# aidevos-open — Canonical Project Truth

> **Single Source of Truth**: Read this file before planning, coding, or reviewing in `aidevos-open`.

---

## 1. Mission & Positioning

**`aidevos-open`** is an **open-source enterprise internal AI-Native R&D delivery platform** licensed under **Apache-2.0**.

- **Input**: Many deterministic, versioned `OpenSpec` change contracts.
- **Output**: Many verified, auditable, SHA-bound Pull Requests / Merge Requests across **GitHub**, **GitHub Enterprise (GHE)**, and **GitLab** (plus **Gitea** for local self-contained demos).
- **Problem Solved**: Eliminates engineers sitting in front of terminals babysitting Claude Code, Codex, or ChatGPT one session at a time, while preventing unverified "AI slop PRs", reward-hacking test edits, secret leakage, and review overload.

### Explicit Non-Goals (Permanent Boundaries)
- **Zero Commercialization**: No hosted checkout, consumer monetization surfaces, transaction services, funnels, or monetized delivery tables. Capacity control is purely engineering **Resource & Quota Guardrails** (`quota_policies`).
- **Not a Monolithic DevOps Suite**: Does not replace GitLab CI / GitHub Actions / Jenkins, Jira / Linear, or IDEs like Cursor. It is the governed delivery engine between `OpenSpec` and your Git Forge.
- **No Freeform Drag-and-Drop DAG Canvas**: Workflows are versioned declarative YAML/JSON SOP templates backed by a non-Turing-complete state machine.

---

## 2. Core Architectural Invariants

0. **Repo-Native OpenSpec Single Source of Truth (Zero Detached Uploads)**:
   - OpenSpec artifacts (`openspec/changes/<change-id>/{proposal.md, design.md, tasks.md, specs/...}`) ALWAYS live inside the **source Git repository** — authored alongside the real codebase where full context exists.
   - `aidevos-open` NEVER treats detached manual web uploads as canonical specs. Instead, it discovers, lints, and freezes `openspec/changes/*` directly from GitHub / GHE / GitLab / Gitea pinned to exact `source_sha`, then iterates continuously via Git push/webhook triggers.
   - `aidevos-open` itself dogfoods this exact loop through its own [`openspec/`](openspec/) directory and [`ROADMAP.md`](ROADMAP.md).

1. **Minimal 13-Table PostgreSQL Schema (`packages/db/migrations/0001_initial.sql` through `0003_issue_intake.sql`)**:
   - Delivery core: `orgs`, `projects`, `specs`, `workflow_templates`, `runs`, `tasks`, `task_edges`, `artifacts_evidence`, `pull_requests`, `audit_events`, `quota_policies`, `resource_locks`.
   - Upstream intake: `issue_intakes`, with strict org-level `FORCE ROW LEVEL SECURITY`, unique external issue identity, and active `reserved_change_key` isolation.
   - Typed `runs.run_kind` separates implementation runs from spec-authoring runs, while `specs` retains exact issue and authoring-PR lineage.
   - Append-only triggers remain on `artifacts_evidence` and `audit_events`, and task sandboxes receive zero DB credentials.
   - **Current 31-table PostgreSQL 16 schema with `FORCE ROW LEVEL SECURITY`** spans 8 migrations from `0001_initial.sql` through `0008_delivery_plans.sql`.
   - `0006_product_topology.sql` adds Product Topology: `products`, `product_projects`, and `product_repo_edges`.
   - `0007_requirement_delivery.sql` adds Immutable Requirement Delivery: `requirements`, `requirement_snapshots`, `requirement_confirmations`, `requirement_defects`, and `requirement_comments`.
   - `0008_delivery_plans.sql` adds Cross-Repo Delivery Plans: `delivery_plans` and `delivery_plan_items`.
2. **Non-Turing-Complete SOP State Machine**:
   - 4 node kinds: `agent`, `script`, `human_gate`, `system`.
   - 2 edge kinds: `success` (acyclic, verified via Kahn's algorithm) and `failure_loop` (explicitly bounded `max_loops` + run-level `rework_left`).
   - Rework or rebase increments `generation`, invalidating prior approvals and stale candidate evidence.
3. **Parallel Multi-Spec → Multi-PR Execution**:
   - Every run writes to an isolated immutable candidate ref: `refs/heads/ai-delivery/<org>/<run>/g<generation>`.
   - Independent runs targeting the same base branch execute in parallel; only explicitly declared shared resources acquire `resource_locks`.
   - Merge ordering delegates to native Forge Merge Queues / GitLab Merge Trains or bounded server-side rebase (`generation + 1`).
4. **Zero-Secret Two-Phase Sandboxes**:
   - Phase 1 (`hydrate`): Controlled access to internal package mirrors with install hooks disabled (`--ignore-scripts`), producing an immutable snapshot digest.
   - Phase 2 (`start`): `agent` runs with `network='gateway-only'`; independent `script` verifier runs with `network='none'` on a read-only candidate bundle.
   - Zero `docker.sock`, zero PostgreSQL credentials, zero raw Forge write tokens inside any task container.
5. **Immutable Exact-SHA Evidence & Fail-Closed Publication**:
   - `head_sha` (40-char SHA-1 / 64-char SHA-256) and canonical binary `diff_sha` (SHA-256) are strictly separate columns.
   - Verification, human approval, HMAC/KMS attestation, and idempotent PR/MR publication MUST bind to the exact same `(org_id, run_id, generation, head_sha, diff_sha)`.
6. **Strict Lease Fencing (`generation + lease_epoch + lease_owner`)**:
   - Every heartbeat and terminal task completion verifies active ownership and epoch against DB time so stale/crashed workers can never overwrite newer attempts.

---

## 3. Repository Layout

- `apps/control-plane` — Fastify API, SOP scheduler, trusted publisher, OIDC/dev auth guard
- `apps/worker` — Trusted worker pool, lease heartbeat loop, sandbox lifecycle runner
- `apps/web` — 4-Screen Fleet Console (`Spec Intake`, `Batch Dispatch`, `Fleet Tower`, `PR Evidence Cockpit`)
- `packages/contracts` — TypeScript + Zod domain schemas & 5 pluggable enterprise adapter interfaces
- `packages/db` — 31-table PostgreSQL 16 migration set & migration runner
- `packages/openspec` — OpenSpec loader, pre-flight linter/sizing, blast-radius overlap detector, SOP DAG compiler
- `packages/orchestration` — State machine, lease fencing, failure classification, fair quota admission, idempotency keys
- `packages/forge` — `GitHub`, `GitHub Enterprise (GHE)`, `GitLab`, and `Gitea` adapters + contract tests
- `packages/coder` — `claude-code`, `codex`, `opencode`, `internal-cli`, `demo` adapters + cross-backend credential stripping
- `packages/llm-gateway` — Corporate LLM gateway env/CA/proxy/air-gapped policy builder
- `packages/sandbox` — `DockerSandboxProvider` (hydrate + isolate) & K8s Job provider contract
- `packages/evidence` — Canonical `diff_sha`, HMAC keyring attestor, fail-closed release eligibility verifier

---

## 4. Roadmap & Hard Acceptance Gates

- **v0.1 (Day 1–30)**: Clean greenfield kernel, 13-table schema (12-table delivery core plus org-isolated issue intake), GitHub / GHE / GitLab / Gitea adapters, Docker two-phase sandbox, SHA-bound attestation, 10-minute `docker compose up` demo, Wave 1 internal pilot (`Test Backfill` / `Mechanical Migration` / `Targeted Bugfix`, ≥ 30 merged PRs, 0 fake-pass / 0 secret leaks).
- **v0.2 (Day 31–60)**: 10–20 concurrent Fleet Tower UX, batch dispatch with path-overlap wave planning, cross-model adversarial review, Issue→OpenSpec compiler, OIDC + corporate LLM gateway + private mirrors, ≥ 65% first-pass merge rate.
- **v1.0 (Day 61–90)**: Kubernetes Job / Kata provider (50–100 concurrent runs), KMS/HSM attestation, Helm chart, full 5-scenario fault-injection gate GREEN, ≥ 75% first-pass merge rate across multi-team rollouts.
