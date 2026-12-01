# aidevos-open

**Open-Source Enterprise AI-Native R&D Delivery Engine**

> Compile **many deterministic `OpenSpec` contracts** into **many verified, SHA-bound Pull Requests / Merge Requests** — autonomously, at fleet scale, inside your enterprise intranet.

[![License](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)

---

## Why `aidevos-open`?

Engineering teams adopting Claude Code, Codex, OpenCode, or internal coding CLIs quickly hit the same wall: engineers sit in front of terminals babysitting one agent session at a time, while unverified AI PRs flood code review and break CI.

`aidevos-open` is the **delivery control plane between `OpenSpec` and your Git Forge** (GitHub, GitHub Enterprise, GitLab, Gitea):

- **Repo-Native Spec Intake**: OpenSpec artifacts (`openspec/changes/<id>/`) ALWAYS live inside the source Git repository where full code context exists — discovered and frozen by exact `source_sha` via Git sync/webhooks (zero detached web uploads), with pre-flight linting, blast-radius sizing, and path-overlap detection across concurrent specs.
- **Multi-Spec → Multi-PR Concurrency**: Declarative, non-Turing-complete SOP engine (`agent` / `script` / `human_gate` / `system`) with bounded `failure_loop`, per-candidate branch isolation (`refs/heads/ai-delivery/<org>/<run>/g<gen>`), and Forge Merge Queue / GitLab Merge Train coordination.
- **Zero-Secret Isolated Sandboxes**: Two-phase **Hydrate-then-Isolate** execution — hydration uses private enterprise mirrors with install hooks disabled; agent containers only reach the enterprise LLM Gateway (`gateway-only`); independent verifiers run completely offline (`--network=none`). Task containers never receive `docker.sock`, PostgreSQL credentials, or raw Git write tokens.
- **Immutable SHA-Bound Evidence**: Independent canonical `diff_sha` computation + HMAC/KMS signed attestation bound strictly to `(org, run, generation, head_sha, diff_sha)`. Zero fake-pass PRs.
- **Enterprise-Native Day 1**: First-class `GitHub`, `GitHub Enterprise (GHE)`, and `GitLab` (Self-Managed & SaaS) adapters, corporate LLM Gateway with custom CA/proxy support, OIDC + Postgres RLS, and pure capacity quota guardrails (zero SaaS billing baggage).

## Architecture Overview

```text
Frozen OpenSpec (Git / Issue Compiler)
  -> Control Plane (Fastify API + 4-Screen Fleet Web + Scheduler + Publisher)
    -> PostgreSQL (12 Core Tables + Org RLS) + Content-Addressed Object Store
    -> Trusted Worker Pool (Docker Compose -> Kubernetes Jobs / Kata / Firecracker)
      1. Hydration Sandbox      (Private Mirrors + Corp CA, --ignore-scripts)
      2. Agent Sandbox          (network=gateway-only, Zero Secrets, Fresh-Context CLI)
      3. Independent Verifier   (network=none, Read-Only Candidate Bundle)
      4. Attestor               (Canonical diff_sha + HMAC/KMS Key-Rotated Signature)
      5. Trusted Publisher      (Idempotent Exact-SHA Push -> GitHub / GHE / GitLab / Gitea)
```

## 10-Minute Local Quickstart

```bash
# 1. Start PostgreSQL + local Gitea + demo LLM gateway + control-plane + worker
docker compose up -d

# 2. Open the 4-Screen Fleet Console (loopback by default)
open http://127.0.0.1:4100
```

Or run the TypeScript monorepo locally:

```bash
pnpm install
pnpm typecheck
pnpm test
pnpm build
```

## Documentation & Self-Bootstrapping Roadmap

1. [Roadmap & Wave 1–3 OpenSpecs](ROADMAP.md) — Self-bootstrapping evolution plan (`openspec/changes/001..005` ready)
2. [Quickstart](docs/quickstart.md) — 10-minute local `docker compose up` walkthrough
3. [Architecture](docs/architecture.md) — Repo-native OpenSpec sync, 12-table schema, state machine, concurrency & fencing
4. [Adapters](docs/adapters.md) — GitHub / GHE / GitLab / Gitea, Coder Backends, LLM Gateway, Sandboxes
5. [Enterprise Deployment](docs/enterprise.md) — OIDC, RLS, Corporate CA, Private Mirrors, K8s/Kata
6. [Operations](docs/operations.md) — Failure taxonomy, reaper, observability, fault-injection gates

## License

Licensed under the [Apache License 2.0](LICENSE). Contributions require DCO (`git commit -s`). See [CONTRIBUTING.md](CONTRIBUTING.md).
