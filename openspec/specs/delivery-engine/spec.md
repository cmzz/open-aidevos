# Living Specification: `aidevos-open` Core Delivery Engine

> Consolidated living baseline updated through OpenSpecs `001`–`018`.

## 1. Repo-Native OpenSpec Truth & Git-Pinned Discovery
- Canonical specs live in `openspec/changes/<change-id>/` inside the source repository.
- When syncing a real Git repository at `source_sha`, `SpecSyncService` extracts and scans the exact pinned Git tree (`git archive <source_sha> openspec`) to prevent dirty worktree drift.
- Webhook ingress deduplicates by `(forgeKind, deliveryId)` and resolves projects via `resolve_project_by_forge_repo` safely under `NOBYPASSRLS`.

## 2. Durable PostgreSQL 16 State Machine & Lease Fencing
- All 11 org-scoped tables enforce `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY` under a `NOBYPASSRLS` application role.
- `ControlPlaneOrchestrator` persists templates, runs, tasks, edges, evidence, pull requests, and audit events in PostgreSQL so control-plane restarts preserve active runs seamlessly.
- `claimNextTask` locks `quota_policies FOR UPDATE` and strictly excludes `human_gate` and `system` tasks.
- Every heartbeat and terminal completion (`completeTaskFenced`) validates `(org_id, run_id, task_id, generation, lease_epoch, lease_owner)` against PostgreSQL `now()`.
- `prs_one_active` restricts uniqueness to `('intent', 'reconciling', 'open')`, permitting bounded `generation + 1` auto-rebase (`stale` prior PR).

## 3. Two-Phase Zero-Secret Sandboxes & Anti-Reward-Hacking
- `agent` tasks execute inside isolated `gateway-only` containers (`uid=10001`, `CapDrop: ALL`, `no-new-privileges`, strict env allowlist); zero DB/Docker/Forge/Attestation secrets ever enter task containers.
- `script` verifiers mount candidate checkouts read-only (`:ro` + bounded `/tmp` tmpfs) under `--network=none`, independently recompute canonical `diff_sha`, evaluate aggregated workflow `immutablePaths` and `allowedWriteGlobs`, and enforce hard deadlines + immediate termination on heartbeat `409`.
- Kubernetes/Kata execution uses `KubernetesJobSandboxProvider` + `K8sHttpApiTransport` with `backoffLimit: 0`, `automountServiceAccountToken: false`, and dual `NetworkPolicy` isolation (`sandbox-agent` gateway-only + `sandbox-verifier` deny-all egress).

## 4. Fail-Closed Attestation, ObjectStore & Idempotent Multi-Forge Publish
- `script` completions require explicit `exitCode === 0` and exact `headSha`/`diffSha` matching the candidate.
- Human approval requires exact `(expectedGeneration, expectedHeadSha, expectedDiffSha)` and supports optional `CODEOWNERS` and segregation of duties (`initiator !== approver`).
- Evidence and attestations persist in content-addressed `ObjectStore` (shared filesystem volume or S3/MinIO SigV4) with SHA-256 read verification; `ATTESTATION_MODE=kms` supports `EcdsaKmsAttestor` + HashiCorp Vault Transit.
- Publication refuses candidate ref drift, enforces fail-closed `file://` bundle verification, performs idempotent PR/MR upserts across GitHub/GHE/GitLab/Gitea, and exposes `/api/v1/runs/:id/reconcile-publish` for crash recovery.

## 5. Fleet Operations, Batch Waves, Cross-Model Review & Issue Compiler
- `POST /api/v1/batches` enforces Wave Barriers for overlapping `targetPaths`; `review_merged` webhooks mark PRs `merged`, compute `openspec/changes/archive/` paths, and release Wave `N+1`.
- Cross-model review (`POST /api/v1/review/evaluate` & read-only `cross_review` tasks) enforces implementer model family ≠ reviewer model family and zero blockers.
- `POST /api/v1/specs/compile-issue` and `pnpm cli` compile issues into lint-passing repo-native OpenSpec draft PR bundles.
- Production Auth (`AUTH_MODE=oidc`) supports static keys and dynamic `OIDC_JWKS_URI` (`kid` rotation), requires `WORKER_AUTH_TOKEN` on `/api/v1/worker/*`, and exposes Prometheus `/metrics`.
