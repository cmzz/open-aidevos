# aidevos-open Evolution Roadmap (Self-Bootstrapping via Repo-Native OpenSpec)

> **Core Loop**: OpenSpec artifacts live inside the source repository (`openspec/changes/<id>/`). Engineers author specs where full code context exists, push to Git, and let `aidevos-open` discover, execute, verify offline, and deliver exact-SHA PRs/MRs.
>
> **Self-Bootstrapping Strategy**: Wave 1 (`001`–`005`) brings the end-to-end delivery engine online. Starting from Wave 2 (`006`+), `aidevos-open` consumes its own `openspec/changes/*` directory and delivers verified PRs against itself.

---

## 1. Capability Heritage & Benchmark Absorption Matrix

Every feature on this roadmap is explicitly traceable either to **battle-tested engineering assets from our blueprint repo (`aidevos`)** or to **proven patterns absorbed from industry & open-source benchmarks**:

| Capability Area | Inherited from Blueprint (`aidevos`) | Absorbed from Industry / OSS Benchmarks | Target OpenSpec |
| :--- | :--- | :--- | :--- |
| **Repo-Native Spec Discovery & In-Repo Policy** | `OpenSpec` directory conventions & pre-flight checks | **OpenAI Symphony** (`WORKFLOW.md` in-repo policy) + **GitHub Spec Kit** (constitutional constraints) | `001-repo-native-openspec-sync` |
| **Deterministic DAG Scheduler & Fencing** | Non-Turing-complete SOP engine (`agent`/`script`/`human_gate`, bounded `failure_loop`, coalescer) | **Stripe Minions** (strict 2-retry cap + 100% human review) + **Codex Audit** (`generation + lease_epoch + owner` fencing) | `002-pg-dag-scheduler-and-lease-fencing` |
| **Two-Phase Zero-Secret Sandbox & Anti-Cheating** | `Hydrate-then-Isolate` Docker (`--ignore-scripts` → `--network=none`, `uid=10001`, `CapDrop: ALL`, orphan reaper) | **GitLab Duo SRT** (default-deny egress allowlist & probe) + **Thoughtworks Radar / EvilGenie** (immutable test-dir anti-reward-hacking guard) | `003-two-phase-docker-sandbox-and-worker` |
| **SHA-Bound Attestation & Multi-Forge Publish** | Out-of-workspace HMAC manifest (`timingSafeEqual`), `GIT_ASKPASS`, exact-SHA PR writeback | **Ramp Inspect** (initiator attribution & segregation of duties) + **GitLab/GHE/GitHub/Gitea** unified `GitForgeAdapter` | `004-sha-bound-attestation-and-multi-forge-publish` |
| **4-Screen Fleet Console & 10-Min Quickstart** | 4-screen monochrome console + colored unified diff + 1-click Approve/Retry | **Vibe Kanban** (zero-friction multi-task UX) + **Codex Audit** (self-contained local Gitea `docker compose up` loop) | `005-fleet-console-live-wiring-and-compose-e2e` |
| **Multi-CLI Fresh-Context & Adversarial Review** | Cross-backend `coder-bridge` (`claude-code` + `codex` read-only review + credential stripping) | **Factory.ai Missions** (Fresh-Context Workers per milestone) + **Tencent LoopForge** (multi-CLI wrapper + role separation) + **OpenHands ACP** | `006-multi-cli-fresh-context-and-cross-model-review` |
| **Enterprise Identity, Gateway & FinOps Guardrails** | AES-256-GCM secret isolation & hard run/token safety caps | **OpenHands Enterprise** (OIDC/SAML/RBAC/Audit — delivered **100% open-source** here!) + **Corporate CA / Private Mirrors / FinOps Token Caps** | `007-enterprise-oidc-rls-and-llm-gateway` |
| **Multi-PR Batch Waves, Rebase & Merge Trains** | Per-run isolated candidate branch namespace | **Spotify Honk** (1,000 PR/10 days batch migration waves) + **GitHub Merge Queue / GitLab Merge Trains** + bounded `generation + 1` auto-rebase | `008-multi-pr-merge-train-and-auto-rebase` |
| **K8s/Kata Scale-Out & Fault-Injection Gates** | 4-method pluggable `SandboxProvider` contract | **OpenHands / LoopForge K8s** (`backoffLimit: 0` Jobs + Kata/Firecracker) + **5-Scenario Fault-Injection Release Gate** | `009-k8s-job-kata-scale-and-fault-injection-gates` |

---

## 2. Three-Wave Evolution Roadmap (Code-Verified Honest Status)

> **Status Discipline**:
> - **Live E2E Proven**: Verified end-to-end against real PostgreSQL 16 + real Docker `--network=none` + real Git bundle push (`pnpm verify:live` & `pnpm verify:e2e-live`).
> - **Modules Verified**: Core logic, contracts, and unit/fault-injection tests pass, with remaining production runtime wiring explicitly listed in Section 2.5 below.

### Wave 1 — v0.1 Self-Bootstrapping Delivery Core (Day 1–30)
> **Goal**: Push an OpenSpec into a source Git repo → `aidevos-open` discovers it automatically, runs isolated coding + offline verification, attests exact `head_sha` & `diff_sha`, and publishes a verified PR/MR on Gitea, GitHub, GHE, or GitLab.

| Order | OpenSpec Change ID | Honest Status | Key Outcome & Verification |
| :---: | :--- | :--- | :--- |
| 1 | [`001-repo-native-openspec-sync`](openspec/changes/001-repo-native-openspec-sync/proposal.md) | **Live E2E Proven** | Scans `openspec/changes/*` at exact `source_sha`, persists to live PostgreSQL 16 (`PgSpecStore`), dogfoods all 9 repo OpenSpecs, push webhook sync verified. |
| 2 | [`002-pg-dag-scheduler-and-lease-fencing`](openspec/changes/002-pg-dag-scheduler-and-lease-fencing/proposal.md) | **Live DB + Unit Proven** | `PgOrchestrationRepository` verified live on Postgres 16 (`FOR UPDATE SKIP LOCKED` + fenced lease renewal + RLS); `DagSchedulerEngine` wired in Control Plane (`runs/tasks` full Postgres swap tracked in §2.5). |
| 3 | [`003-two-phase-docker-sandbox-and-worker`](openspec/changes/003-two-phase-docker-sandbox-and-worker/proposal.md) | **Live E2E Proven** | Real Docker `--network=none` + `/workspace` bind mount + `uid=10001` + `CapDrop: ALL` + `evaluateDiffPolicy` + real `git bundle` export & 0 leaked containers proven live (`pnpm verify:e2e-live`). |
| 4 | [`004-sha-bound-attestation-and-multi-forge-publish`](openspec/changes/004-sha-bound-attestation-and-multi-forge-publish/proposal.md) | **Live E2E Proven** | `approve(publishNow:true)` -> HMAC attestation -> `verifyReleaseEligibility` -> real `pushCandidateBundleExact` Git push into bare remote -> exact-SHA PR #1 verified live (`remote SHA === attested SHA`). |
| 5 | [`005-fleet-console-live-wiring-and-compose-e2e`](openspec/changes/005-fleet-console-live-wiring-and-compose-e2e/proposal.md) | **Live API + UI Built** | 4-screen Fleet Console wired to live Control Plane endpoints + SPA static serving + `pnpm verify:e2e-live` GREEN (live Gitea Compose bootstrap automation tracked in §2.5). |

---

### Wave 2 — v0.2 Enterprise Multi-PR Fleet & Governance (Day 31–60)

| Order | OpenSpec Change ID | Honest Status | Key Outcome & Verification |
| :---: | :--- | :--- | :--- |
| 6 | [`006-multi-cli-fresh-context-and-cross-model-review`](openspec/changes/006-multi-cli-fresh-context-and-cross-model-review/proposal.md) | **Modules Verified** | Fresh-Context CLI argv builders (`claude-code`, `codex`, `opencode`) + credential stripping + `parseCrossModelReview` / `evaluateCrossModelGate` tested (live containerized CLI invocation & Issue→Spec compiler in §2.5). |
| 7 | [`007-enterprise-oidc-rls-and-llm-gateway`](openspec/changes/007-enterprise-oidc-rls-and-llm-gateway/proposal.md) | **Wired + Live RLS Proven** | `verifyOidcBearerToken` (`RS256`/`HS256`) + RBAC wired into Control Plane `onRequest`/`approve`; Postgres 16 `NOBYPASSRLS` cross-org isolation proven live; `CODEOWNERS` parser tested. |
| 8 | [`008-multi-pr-merge-train-and-auto-rebase`](openspec/changes/008-multi-pr-merge-train-and-auto-rebase/proposal.md) | **Wired + Modules Verified** | `planBatchExecutionWaves()` wired into `POST /api/v1/batches`; bounded `generation + 1` auto-rebase planner & `openspec/changes/archive/` helper verified. |

---

### Wave 3 — v1.0 Multi-Team Scale & Fault-Injection Hardening (Day 61–90)

| Order | OpenSpec Change ID | Honest Status | Key Outcome & Verification |
| :---: | :--- | :--- | :--- |
| 9 | [`009-k8s-job-kata-scale-and-fault-injection-gates`](openspec/changes/009-k8s-job-kata-scale-and-fault-injection-gates/proposal.md) | **Modules + Soak Verified** | `KubernetesJobSandboxProvider` (`backoffLimit: 0`, Kata, no SA token), `EcdsaKmsAttestor` rotation/revocation, 4-language Dockerfiles, Helm Chart, and 5-scenario Fault-Injection + 100-concurrency soak suite GREEN. |

---

### 2.5 Next-Iteration Plan (Phases A–C / OpenSpecs `010`–`018`)

> **Verification Calibration Policy**: Starting with Phase A (`010`+), a change is ONLY marked **Done (Verified)** after passing live runtime E2E gates (real PostgreSQL 16 under `NOBYPASSRLS`, real containers/sandboxes, and real Git/Forge verification).

#### Phase A (Wave 4) — Trust-Chain Hardening, 10-Min Compose & Self-Dogfood PR

| Order | OpenSpec Change ID | Status | Key Outcome & Verification |
| :---: | :--- | :--- | :--- |
| 10 | [`010-durable-pg-control-plane-and-worker-auth`](openspec/changes/010-durable-pg-control-plane-and-worker-auth/proposal.md) | **Live E2E Proven** | `ControlPlaneOrchestrator` full PostgreSQL 16 state cutover (mid-run Control-Plane restart recovery proven live in `pnpm verify:e2e-live`), `0002_runtime_hardening.sql` (`FORCE RLS`, `prs_one_active` fix excluding `stale`, spec metadata, `resolve_project_by_forge_repo`), fail-closed `WORKER_AUTH_TOKEN`, system-task isolation, background lease reaper. |
| 11 | [`011-git-pinned-sync-and-sandboxed-coder-verifier`](openspec/changes/011-git-pinned-sync-and-sandboxed-coder-verifier/proposal.md) | **Implemented + Live Docker Proven** | `git archive <source_sha>` pinned spec scanning, `DefaultSecretResolver` + `ALLOWED_FORGE_INSTANCES`, webhook delivery dedupe, real Phase-1 `hydrate()` (`--ignore-scripts`), sandboxed `gateway-only` agent CLI execution, shared Docker volume, `:ro` offline verifier recomputing canonical `diff_sha` with enforced deadline timeouts & `409` lease-loss kill. |
| 12 | [`012-fail-closed-evidence-and-idempotent-publish`](openspec/changes/012-fail-closed-evidence-and-idempotent-publish/proposal.md) | **Implemented + Live E2E Proven** | Strict `(org_id, run_id, generation, head_sha, diff_sha)` verification & real template/policy/toolchain digests, `FileSystemObjectStore` + `S3CompatibleObjectStore` (SigV4), durable PG `pull_requests` + `/reconcile-publish`, fail-closed `pushCandidateBundleExact`, idempotent Gitea/GitHub/GitLab upserts. |
| 13 | [`013-compose-quickstart-ci-and-self-dogfood`](openspec/changes/013-compose-quickstart-ci-and-self-dogfood/proposal.md) | **Live Compose Gitea PR Proven (52.4s)** | Multi-stage `control-plane.Dockerfile` / `worker.Dockerfile`, upgraded `node.Dockerfile` (`pnpm` + optional CLI), zero-touch `deploy/compose/bootstrap.mjs` (DB migrate + `NOBYPASSRLS` role + Gitea admin/PAT token/repo + `first-change` push), `.github/workflows/ci.yml`, structured JSON logging & `/metrics`. **Proven live via `pnpm verify:compose-e2e`: cold-start Time-to-First-PR = 52.4s (< 600s) with real Gitea PR #1 + exact-SHA `success` Check!** |

#### Phase B (Wave 5) — Enterprise Pilot (≥ 30 PRs), Fleet Console v2 & 15-Concurrency Wave 2 Gate

| Order | OpenSpec Change ID | Status | Key Outcome & Verification |
| :---: | :--- | :--- | :--- |
| 14 | `014-enterprise-oidc-gateway-and-fleet-console-v2` | **Live UI + E2E Proven** | Dynamic `OIDC_JWKS_URI` (`kid` rotation) + `GET /api/v1/auth/me`, `CODEOWNERS` + segregation of duties, Run controls (`cancel`/`retry`/`rebase`/live SSE `/api/v1/events`), Fleet Console v2 verified in real browser (`ego-browser`): project switcher, `+ Register Repo` auto-clone, `+ Compile Issue` OpenSpec compiler, lint diagnostics, pre-dispatch wave preview, triage lanes, line-colored `DiffLine` renderer, verifier logs, cross-model review & immutable Audit Trail timeline, attestation badge. |
| 15 | `015-enforced-batch-waves-merge-train-and-lifecycle` | **Live PG Multi-Instance Proven** | **Durable PostgreSQL Batch Wave Barrier** (persisted in `runs.policy_snapshot` + `tasks.state='blocked'` within the 12-table schema; survives Control Plane restart & unlocks atomically across HA replicas via `releaseNextWaveOnRunMerged`), GitHub GraphQL `enqueuePullRequest`, `review_merged` webhook marking PR `merged` + archive path + releasing Wave `N+1`, bounded `generation + 1` rebase marking prior PR `stale`. |
| 16 | `016-issue-to-openspec-cross-model-review-and-wave2-pilot` | **Wired + Unit/API Proven (Wave 2 Pilot Next)** | Read-only `cross_review` execution + `POST /api/v1/review/evaluate`, **polyglot OpenSpec `verificationCommands` override**, **in-repo `WORKFLOW.md` + OpenSpec mission brief**, **`g1 -> g2` failure_loop log feedback injection** (`previousFailureFeedback`), `compileIssueToOpenSpecDraft` (API + CLI + Screen 1 UI), and `pnpm cli`. *(Next: live 15+ concurrent team pilot metrics)* |

#### Phase C (Wave 6) — Kubernetes/Kata Scale-Out, KMS & 100-Concurrency Certification (v1.0)

| Order | OpenSpec Change ID | Status | Key Outcome & Verification |
| :---: | :--- | :--- | :--- |
| 17 | `017-live-k8s-kata-kms-and-production-helm` | **Implemented (Ready for Cluster Soak)** | `K8sHttpApiTransport` + `emptyDir` `:ro` verifier mounts wired into worker `SANDBOX_PROVIDER=kubernetes|kata`, `createVaultTransitSigner` wired into `ATTESTATION_MODE=kms`, complete Helm chart (`Service`, `ServiceAccount`/`Role`/`RoleBinding`, dual `NetworkPolicy`, `PDB`, `HOST=0.0.0.0`, CA ConfigMap mounts). |
| 18 | `018-distributed-fault-certification-and-v1-release` | **Live 5-Gate Multi-Instance Proven (Team Rollout Next)** | **All 5 live multi-instance fault-injection gates proven via `pnpm verify:fault-gates-live`** (2 Control Planes + PG16 `NOBYPASSRLS` `FORCE RLS` + DB-clock lease expiry & reaper + post-PR disconnect `/reconcile-publish` + `stale`/g2 rebase + real Docker `--network=none` `:ro` write-block probe). Remaining external gate for `v1.0.0`: 100-concurrency K8s/Kata cluster soak & ≥ 300 merged PRs across ≥ 3 teams. |

#### Phase D (Waves 7–9) — Upstream `Issue → OpenSpec → Impl` Closed Loop (Self-Dogfooding Queue)
> **Self-Iteration Discipline**: Following runtime/UX/CLI polish (`019`–`027`), OpenSpecs `028`–`032` extend `aidevos-open` upstream to cover **Issue/Bug Triage → Investigation → Grounded OpenSpec PR → Spec Finalization → Impl Delivery** via a dedicated `packages/issue-intake` domain module, 13th `issue_intakes` table (`FORCE RLS`), 7 Anti-Slop gates, and dual-path Spec Discovery / `aidevos/auto-impl` handoff — executed strictly through `aidevos-open`'s own self-iteration loop.

| Order | OpenSpec Change ID | Status | Key Outcome & Verification |
| :---: | :--- | :--- | :--- |
| 28 | [`028-issue-intake-kernel-prerequisites`](openspec/changes/archive/028-issue-intake-kernel-prerequisites/proposal.md) | **Self-Bootstrapped & Merged (PR #13–#18)** | Fix Postgres multi-stage `failure_loop` downstream reset + `policy_denied` fail-fast, durable PG webhook dedupe & default-branch sync fence, Forge header routing & Gitea Draft support, `:ro` `readOnlyWorkspace` decoupling & `cross_review` gateway env fix, `git diff --raw -z` mode audit, and trusted `verificationCommands` allowlist anti-RCE. |
| 29 | [`029-issue-intake-schema-and-forge-adapters`](openspec/changes/archive/029-issue-intake-schema-and-forge-adapters/proposal.md) | **Self-Bootstrapped & Merged (PR #19, #21, #23)** | Add `0003_issue_intake.sql` (13th table `issue_intakes` + `FORCE RLS`, typed `runs.run_kind`, `specs` lineage FKs), `PgIssueIntakeRepository`, and Forge-agnostic `GitForgeAdapter` Issue/Comment/Label/Actor/Review methods across GitHub, GHE, GitLab, and Gitea. |
| 30 | [`030-issue-triage-and-grounded-spec-pr`](openspec/changes/archive/030-issue-triage-and-grounded-spec-pr/proposal.md) | **Self-Bootstrapped & Merged (PR #22, #24–#28)** | Deliver `packages/issue-intake` bounded context, tiered `bugfix`/`feature` SOP templates, Worker `investigate`/`author_spec`/offline `verify_spec` (6 Anti-Slop gates + exact-SHA attestation), single idempotent Triage Card, Dual-Path Spec PR merge handoff (default Spec Discovery + opt-in `aidevos/auto-impl`), and Fleet Console Screen 1 "Issue Pipeline" tab. |
| 31 | [`031-interactive-spec-refinement-and-handoff`](openspec/changes/archive/031-interactive-spec-refinement-and-handoff/proposal.md) | **Self-Bootstrapped & Merged (PR #29, #31)** | Add maintainer-gated multi-turn clarification resume, heterogeneous `spec_cross_review` (7th Anti-Slop gate), optional offline `repro` probe, superseding `g1 → g2` Spec PR revisions, and cryptographic Landing Proof atomic merge-to-impl finalization. |
| 32 | [`032-policy-auto-triage-and-tracker-connectors`](openspec/changes/archive/032-policy-auto-triage-and-tracker-connectors/proposal.md) | **Self-Bootstrapped & Merged (PR #30, #32–#33)** | Add opt-in `WORKFLOW.md` low-budget auto-triage policy, two-tier FinOps capacity & pre-fanout rate guardrails, read-only Jira/Linear `IssueTrackerAdapter` connectors, and `1 Issue → N OpenSpecs` decomposition lineage. |

#### Phase E (v0.3–v0.4, OpenSpecs `063`–`068`) — Multi-System Product Delivery & Cross-Repo Orchestration
> **Strategic Evolution**: Following v0.2.0 Accounts, Settings Hub, Collaboration Workbench, and K8s hardening (`033`–`062`), Phase E elevates `aidevos-open` from a single-repo delivery engine into an open-source **Product-to-Code Multi-Repo AI Delivery Platform** using a **Two-Tier Immutable Contract** model: **L1 Product Intent Contracts** (immutable PRD + HTML Demo + AI Context snapshots, section-anchored reviews, confirmations, and defects absorbed from `qlj-product-delivery`) bridge via `1 Snapshot → N Repos` Delivery Plans into **L2 Repo-Native OpenSpecs** (`openspec/changes/*` @ `source_sha`), while upholding every `AGENTS.md` invariant.

| Order | OpenSpec Change ID | Milestone | Status | Key Outcome & Verification |
| :---: | :--- | :---: | :--- | :--- |
| 63a | [`063a-product-topology-schema-contracts-and-dag`](openspec/changes/archive/063a-product-topology-schema-contracts-and-dag/proposal.md) | **v0.3** | **Self-Bootstrapped & Merged (PR #76)** | Add `0006_product_topology.sql` (`products`, `product_projects` with `repo_role`/`contract_paths`, `product_repo_edges` + `FORCE RLS`), Zod contracts, Kahn DAG cycle validator/wave planner, and `PgProductRepository`. |
| 63b | [`063b-product-topology-control-plane-routes`](openspec/changes/archive/063b-product-topology-control-plane-routes/proposal.md) | **v0.3** | **Self-Bootstrapped & Merged (PR #77)** | Wire RBAC-guarded `/api/v1/products/*` CRUD + topology member/edge endpoints in Control Plane with cycle rejection, cross-org isolation, and full verification. |
| 65a | [`065a-requirement-snapshots-schema-and-domain`](openspec/changes/archive/065a-requirement-snapshots-schema-and-domain/proposal.md) | **v0.3** | **Self-Bootstrapped & Merged (PR #78)** | Add `0007_requirement_delivery.sql` (`requirements`, append-only `requirement_snapshots` & `requirement_confirmations`, `requirement_defects`, `CHECK`-guarded `requirement_comments` + `FORCE RLS`), Zod contracts, `PgRequirementRepository` (CAS `baseSnapshotId`, `requestId` idempotency, 8-attachment cap), and 29-table `schema.test.ts`. |
| 65b | [`065b-product-delivery-lint-and-context-engine`](openspec/changes/archive/065b-product-delivery-lint-and-context-engine/proposal.md) | **v0.3** | **Implemented & Verified** | Lenient 20MB package validator, Markdown section diff, anti-injection `reviewContext` builder, image magic-byte check, <=15m/30m HMAC capability tokens, and Node `prototypeStorageShim` injector. |
| 65c | [`065c-requirement-packages-http-routes`](openspec/changes/archive/065c-requirement-packages-http-routes/proposal.md) | **v0.3** | **Implemented & Verified** | RBAC-guarded `/api/v1/delivery-spec`, `/api/spec`, `/api/v1/packages/*`, `/api/v1/requirements/*`, auth-proxied defect attachments, zero anonymous routes, and `scripts/import-qlj-delivery.mjs` lossless migration utility. |
| 65 | `065-isolated-html-demo-preview-gateway` | **v0.3** | **Implemented & Verified** | Path-embedded 30m HMAC capability token (`/preview/:access/files/*`), `sandbox allow-scripts allow-forms`, `connect-src 'none'`, read-time `ObjectStore` SHA-256 verification, fail-closed `503` in OIDC mode if `PREVIEW_ORIGIN` is unconfigured, and `event.source`+`origin==='null'` host storage isolation. |
| 66 | `066-delivery-plans-product-bridge-and-console` | **v0.3** | **Implemented & Live UI Verified** | `0008_delivery_plans.sql` (31-table `FORCE RLS` schema), `PgDeliveryPlanRepository`, `/api/v1/delivery-plans/*` Kahn wave planner, and 5-item Craft Console nav (`/inbox`, `/products`, `/plans`, `/specs`, `/runs`) with `/issues → /plans?tab=issues` redirect. |
| 67 | `067-cross-repo-wave-orchestration-and-contract-pinning` | **v0.4** | **Planned** | Cross-repo Kahn wave orchestrator, durable PG `cross_repo_barrier` (`on_pr_merged` / `on_pr_attested`), `git archive <sha> -- <contract_paths>` `contract_bundle_sha` pinning, smart `g+1` cascade (unchanged contract hash skips downstream rerun), and Forge-agnostic `aidevos/delivery-plan-readiness` Check. |
| 68 | `068-behavior-contract-review-and-defect-rework-loop` | **v0.4** | **Planned** | Inject `/workspace-context:ro` (PRD behavior contract + accepted reviews + demo summary) into cross-model `cross_review`, 1-click Defect → Bugfix Run closed loop, and `pnpm verify:multi-repo-e2e` live dual-repo Gitea Compose E2E gate. |

---

## 3. How to Continuously Self-Iterate `aidevos-open`

```text
1. Pick next item in ROADMAP.md
2. Refine openspec/changes/<id>/{proposal.md, design.md, tasks.md, specs/*/spec.md} inside this repo
3. Commit & push the OpenSpec change to Git
4. Dispatch the change through aidevos-open (or local coding workflow during Wave 1 bootstrap)
5. Verify offline (--network=none) -> Inspect canonical diff & SHA attestation -> Merge PR
6. Archive completed change into openspec/changes/archive/ and update living specs in openspec/specs/
```
