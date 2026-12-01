# Quickstart (10-Minute Local Loop)

## Prerequisites

- Docker Desktop / Docker Engine 24+
- Node.js 22+ and `pnpm` 10+ (for local development & running tests)

## Option A: Self-Contained Local Demo (`docker compose up`)

`docker-compose.yml` starts PostgreSQL, a real local Gitea Forge, a private mock LLM gateway (`demo-gateway`), `control-plane`, and `worker`:

```bash
docker compose up -d
open http://127.0.0.1:4100
```

Walkthrough:
1. Open **Spec Intake** and inspect the pre-seeded `first-change` OpenSpec + pre-flight linter status.
2. Switch to **Batch Dispatch**, pick `standard-feature`, and launch the run.
3. Monitor execution in **Fleet Control Tower**.
4. Open **PR Evidence Cockpit**, inspect the canonical unified diff, offline test exit code, and `Verified Commit SHA`, then click **Approve & Publish PR**.
5. Open the created PR in local Gitea (`http://127.0.0.1:3000`) and verify the remote `head_sha` matches the attested SHA.

## Option B: Local Monorepo Development

```bash
pnpm install
pnpm typecheck
pnpm test
pnpm build
```

Run individual apps:

```bash
pnpm dev:control-plane   # http://127.0.0.1:4100
pnpm dev:web             # http://127.0.0.1:5173
pnpm dev:worker
```
