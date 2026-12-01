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

### 2.5 Honest Remaining Production Hardening Backlog (Next Real-World Step)

Before deploying to large enterprise production clusters, complete these concrete runtime wiring items:
1. **Full PostgreSQL State Convergence**: Migrate `DagSchedulerEngine` and `TrustedEvidenceAndPublisher` runtime state in `apps/control-plane` from in-memory maps onto `PgOrchestrationRepository` so Control Plane restarts preserve active runs/tasks/evidence across replicas.
2. **Live Containerized Coding CLI + Hydration**: Execute real `hydrate()` (`npm ci --ignore-scripts` against corporate mirrors) and real `claude-code`/`codex`/`opencode` CLI processes inside `gateway-only` Docker/K8s sandboxes.
3. **Live External Forge Proof**: Run an end-to-end PR/MR against a real remote GitHub Enterprise and Self-Managed GitLab repository (plus full automated Gitea token seeding in `deploy/compose/bootstrap.mjs`).
4. **Enterprise Ecosystem Connectors**: Add built-in Kubernetes REST `K8sTransport` (in-cluster ServiceAccount), AWS KMS / Vault Transit `KmsSignerDelegate`, Jira/Issue→OpenSpec PR compiler, OpenTelemetry metrics exporter, and Slack/Feishu/WeCom approval webhooks.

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
