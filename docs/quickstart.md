# Quickstart (v0.3.1, 10-Minute Local Loop)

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
2. Switch to **Batch Dispatch**, pick **`compose-demo`** (the zero-API-key local Gitea loop), and launch the run.
3. Monitor execution in **Fleet Control Tower**.
4. Open **PR Evidence Cockpit**, inspect the canonical unified diff, offline test exit code, and `Verified Commit SHA`, then click **Approve & Publish PR**.
5. Open the created PR in local Gitea (`http://127.0.0.1:3000`) and verify the remote `head_sha` matches the attested SHA.
If host ports conflict, override them before starting Compose: `POSTGRES_HOST_PORT`, `GITEA_HOST_PORT`, and `CONTROL_PLANE_HOST_PORT` (for example, `POSTGRES_HOST_PORT=15432 GITEA_HOST_PORT=13000 CONTROL_PLANE_HOST_PORT=14100 docker compose up -d`).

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

## Inspect engineering capacity

The Capacity & Locks domain reads the org-scoped capacity snapshot from the Control Plane:

```bash
curl http://127.0.0.1:${CONTROL_PLANE_HOST_PORT:-4100}/api/v1/capacity
```

The response contains `quotaPolicies`, `activeRuns`, `queuedRuns`, and `activeLocks`. These are engineering resource limits and lock observability only.

## Run the operator CLI full loop

Inspect engineering capacity before dispatching work:

```bash
aidevos capacity
```

Dispatch one or more OpenSpecs with independent implementer and reviewer models:

```bash
aidevos dispatch <projectId> <specId...> \
  --template cross-model-hardening \
  --backend codex \
  --model <implementer-model> \
  --reviewer-model <reviewer-model>
```

After offline verification and review, approve the attested candidate and publish it, or reject it with an operator reason:

```bash
aidevos approve <runId> --publish
aidevos reject <runId> <reason>
```

Validate the hardened Kubernetes manifests without applying them:

```bash
helm template aidevos-open deploy/k8s/helm/aidevos-open
```

## Run the independent Spec Auditor workflow

Use the `cross-model-hardening` workflow to implement, run offline verification, and then run a read-only heterogeneous `cross_review` before the human review gate:

```http
POST /api/v1/batches
Content-Type: application/json

{
  "projectId": "<projectId>",
  "specIds": ["<specId>"],
  "templateSlug": "cross-model-hardening"
}
```

The auditor emits per-criterion `criteriaVerdicts` with grounded `file:line` evidence and audits fail-open pitfalls. The workflow supports same-CLI heterogeneous model families through independent implementer and reviewer model routes.

## Verify the signed Gitea issue webhook loop

Run the offline self-check after building the workspace:

```bash
pnpm verify:issue-webhook-e2e -- --self-check
```

This creates an ephemeral Git repository and verifies real `X-Gitea-Signature` HMAC-SHA256 delivery for `review_merged`: a mismatched `merge_commit_sha` is rejected with HTTP `412` and zero runs, while the authentic merged OpenSpec verifies `spec_landing_proof_verified` and dispatches an automatic implementation run. For a running Compose deployment, run `pnpm verify:issue-webhook-e2e` to probe `/healthz`, Gitea health, `GET /api/v1/capacity`, and the live signed webhook endpoint; supply `GITEA_WEBHOOK_SECRET` to enable the signed delivery probe.

## Connect a real repository and coding CLI

For a real GitHub or GitLab repository, configure its Forge connection in the trusted control-plane/worker integration, then dispatch its OpenSpec. In **Screen 2: Batch Dispatch**, use the **Backend/Model** selector to choose `codex`, `claude-code`, `opencode`, or `internal-cli`.

Configure the zero-secret LLM gateway in the trusted deployment environment with `OPENAI_UPSTREAM_URL`, `OPENAI_API_KEY`, and `ANTHROPIC_API_KEY`. The gateway routes requests upstream while task sandboxes receive gateway access rather than raw upstream LLM API keys.

Set public default agent routing with `DEFAULT_AGENT_BACKEND=codex` and `DEFAULT_AGENT_MODEL=gpt-5-codex`; per-dispatch backend/model overrides remain available.

## Trigger Issue-to-OpenSpec authoring

The local state store uses the 33-table PostgreSQL 16 schema across 10 migrations (`0001`–`0010`), including `issue_intakes` with `FORCE ROW LEVEL SECURITY`. Migration `0010_v031_hardening.sql` adds durable `daily_token_usage`, `oidc_pkce_states.browser_binding_hash`, durable delivery plan pins, and nullable `delivery_plans.initiated_by_user_id`. Historical v0.3.0 used the 32-table PostgreSQL 16 schema across 9 migrations (`0001`–`0009`). Trigger the upstream `Issue -> Triage Card -> Grounded Draft OpenSpec PR -> 6 Offline Anti-Slop Gates -> Maintainer Merge -> Verified Code PR` loop with `enqueueSpecAuthoring: true` in the request body:

```http
POST /api/v1/projects/:id/issue-intakes/:issueNumber/author-spec
Content-Type: application/json

{"enqueueSpecAuthoring": true}
```

Inspect project intakes through either CLI entry point:

```bash
pnpm cli intakes <projectId>
node scripts/aidevos-cli.mjs intakes <projectId>
```

GitHub, GHE, GitLab, and Gitea issues use the same forge-neutral intake lifecycle; Jira/Linear read-only connectors provide investigation input without tracker write access.
