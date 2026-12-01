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

## 2. Three-Wave Evolution Roadmap

### Wave 1 — v0.1 Self-Bootstrapping Delivery Core (Day 1–30)
> **Goal**: Push an OpenSpec into a source Git repo → `aidevos-open` discovers it automatically, runs isolated coding + offline verification, attests exact `head_sha` & `diff_sha`, and publishes a verified PR/MR on Gitea, GitHub, GHE, or GitLab.

| Order | OpenSpec Change ID | Status | Key Outcome & Exit Gate |
| :---: | :--- | :--- | :--- |
| 1 | [`001-repo-native-openspec-sync`](openspec/changes/001-repo-native-openspec-sync/proposal.md) | **Done (Verified)** | Scan & sync `openspec/changes/*` from source Git repos at exact `source_sha`; zero manual upload forms; webhook + manual refresh. |
| 2 | [`002-pg-dag-scheduler-and-lease-fencing`](openspec/changes/002-pg-dag-scheduler-and-lease-fencing/proposal.md) | **Done (Core Verified)** | 12-table Postgres repo + DAG scheduler, `FOR UPDATE SKIP LOCKED` fair org scheduling, 60s/15s lease fencing (`generation + lease_epoch + owner`), bounded `failure_loop`, paginated reaper. |
| 3 | [`003-two-phase-docker-sandbox-and-worker`](openspec/changes/003-two-phase-docker-sandbox-and-worker/proposal.md) | **Done (Core Verified)** | Real Docker Engine API `hydrate` + `start` provider, anti-reward-hacking `evaluateDiffPolicy` (immutablePaths / allowedWriteGlobs / CBSE), bare-mirror candidate bundler, worker poll/heartbeat & orphan reaper. |
| 4 | [`004-sha-bound-attestation-and-multi-forge-publish`](openspec/changes/004-sha-bound-attestation-and-multi-forge-publish/proposal.md) | **Done (Core Verified)** | Canonical binary `diff_sha` (`--no-ext-diff`), HMAC keyring attestation, `GIT_ASKPASS` safe push, fail-closed `TrustedEvidenceAndPublisher` reconciler (`intent -> reconciling -> open`), human approve/reject endpoints. |
| 5 | [`005-fleet-console-live-wiring-and-compose-e2e`](openspec/changes/005-fleet-console-live-wiring-and-compose-e2e/proposal.md) | **Done (Core Verified)** | Live 4-screen Fleet Web Console wired to Control Plane APIs, SPA static serving, unified diff cockpit, and full real-Git E2E test (`001 -> 005`). *(Live Compose/Gitea + GitHub/GitLab remote soak next)* |

**Wave 1 Hard Exit Gate**:
- `Time-to-First-PR < 10 min` via `docker compose up` on local Gitea;
- Real E2E verified PR on **GitHub / GHE** AND real MR on **GitLab**;
- `0` fake-pass PRs, `0` leaked containers, `0` DB/Forge/Docker secrets inside task sandboxes;
- **Self-bootstrap milestone**: `aidevos-open` runs `006` against its own repo!

---

### Wave 2 — v0.2 Enterprise Multi-PR Fleet & Governance (Day 31–60)
> **Goal**: Scale from 1 spec to **10–20 concurrent OpenSpecs** across enterprise teams with adversarial cross-model review, corporate OIDC/LLM Gateway, and batch wave conflict orchestration.

| Order | OpenSpec Change ID | Status | Key Outcome & Exit Gate |
| :---: | :--- | :--- | :--- |
| 6 | [`006-multi-cli-fresh-context-and-cross-model-review`](openspec/changes/006-multi-cli-fresh-context-and-cross-model-review/proposal.md) | **Done (Verified)** | Fresh-Context CLI plans (`claude-code`, `codex`, `opencode`) + strict cross-backend credential stripping + `parseCrossModelReview` / `evaluateCrossModelGate` enforcing implementer ≠ reviewer & Blocker gating. |
| 7 | [`007-enterprise-oidc-rls-and-llm-gateway`](openspec/changes/007-enterprise-oidc-rls-and-llm-gateway/proposal.md) | **Done (Verified)** | Cryptographic OIDC JWT (`RS256`/`HS256`) verification + group-to-org RBAC + standard `CODEOWNERS` last-match-wins approver resolver + verified Postgres 16 RLS isolation under `NOBYPASSRLS`. |
| 8 | [`008-multi-pr-merge-train-and-auto-rebase`](openspec/changes/008-multi-pr-merge-train-and-auto-rebase/proposal.md) | **Done (Verified)** | Conflict-graph `planBatchExecutionWaves()` wave partitioning, bounded `generation + 1` auto-rebase (`stale` old PR), and `openspec/changes/archive/YYYY-MM-DD-<change>/` lifecycle archival helper. |

**Wave 2 Hard Exit Gate**:
- 1 engineer comfortably manages **15+ concurrent OpenSpec runs** via Exception-First Fleet Tower;
- First-Pass Merge Rate **≥ 65%** across Wave 1/2 pilot tasks (Test Backfill, Mechanical Migrations, Targeted Bugfixes);
- Reviewer time per PR drops **≥ 40%**.

---

### Wave 3 — v1.0 Multi-Team Scale & Fault-Injection Hardening (Day 61–90)
> **Goal**: Production-grade 50–100 concurrency on Kubernetes/Kata with cryptographic KMS attestation and automated 5-scenario fault-injection certification.

| Order | OpenSpec Change ID | Status | Key Outcome & Exit Gate |
| :---: | :--- | :--- | :--- |
| 9 | [`009-k8s-job-kata-scale-and-fault-injection-gates`](openspec/changes/009-k8s-job-kata-scale-and-fault-injection-gates/proposal.md) | **Done (Verified)** | `KubernetesJobSandboxProvider` (`backoffLimit: 0`, `RuntimeClass: kata`, `automountServiceAccountToken: false`), `EcdsaKmsAttestor` (`ECDSA-P256-SHA256` rotation & revocation), multi-language images (`node`/`python`/`go`/`jvm`), Helm Chart, and certified 5-scenario Fault-Injection + 100-concurrency soak suite. |

**Wave 3 Hard Exit Gate**:
- All 5 Codex Fault-Injection Gates pass (`0` unverified publishes, `0` duplicate active PRs, `0` cross-org RLS leaks, `0` un-reaped orphan sandboxes);
- **≥ 300 merged verified PRs** across ≥ 3–5 internal enterprise teams, First-Pass Merge Rate **≥ 75%**.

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
