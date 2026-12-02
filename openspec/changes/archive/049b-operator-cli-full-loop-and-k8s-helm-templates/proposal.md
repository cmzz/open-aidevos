# OpenSpec Change: 049b-operator-cli-full-loop-and-k8s-helm-templates

## Why

Two enterprise operator & production-deployment gaps remain between `v0.1.0` and `v1.0` readiness:

1. **Operator CLI (`scripts/aidevos-cli.mjs`) cannot close the full terminal loop**: Operators can currently `lint`, `sync`, `intakes`, `dispatch`, `watch`, `status`, and `logs`, but cannot inspect engineering capacity (`aidevos capacity`), dispatch with explicit `--template`, `--backend`, `--model`, or `--reviewer-model` flags (e.g. `cross-model-hardening`), or execute fail-closed SHA-bound `aidevos approve <runId> [--publish]` and `aidevos reject <runId> <reason>` directly from the terminal.
2. **Kubernetes Helm Chart (`deploy/k8s/helm/aidevos-open/`) has no `templates/`**: While `Chart.yaml` and `values.yaml` exist, `deploy/k8s/helm/aidevos-open/templates/` is missing, meaning `helm template aidevos-open deploy/k8s/helm/aidevos-open` renders empty output instead of production-hardened Control Plane, Worker, least-privilege RBAC, and zero-egress sandbox `NetworkPolicy` manifests.

## What Changes

1. **Complete Operator CLI (`scripts/aidevos-cli.mjs` & `packages/openspec/src/cli-smoke.test.ts`)**:
   - Add `aidevos capacity`: fetches `GET ${baseUrl}/api/v1/capacity` and prints formatted JSON (exits 0 on 2xx, 1 otherwise).
   - Add `aidevos approve <runId> [--publish] [--comment <text>]`:
     - Fetches `GET ${baseUrl}/api/v1/runs/${runId}` first to obtain attested `(generation, headSha, diffSha)`.
     - Fails closed (exit code 2) if `headSha` or `diffSha` is missing.
     - Sends `POST ${baseUrl}/api/v1/runs/${runId}/approve` with `{ expectedGeneration, expectedHeadSha, expectedDiffSha, publishNow, comment }`.
   - Add `aidevos reject <runId> <reason...>`:
     - Sends `POST ${baseUrl}/api/v1/runs/${runId}/reject` with `{ reason }` (fails closed with exit code 2 if reason is missing).
   - Extend `aidevos dispatch <projectId> <specId...> [--template <slug>] [--backend <name>] [--model <model>] [--reviewer-model <model>]`:
     - Parses optional flags and forwards `templateSlug`, `agentBackend`, `agentModel`, and `reviewerModel` cleanly into `POST ${baseUrl}/api/v1/batches`.
   - Update `--help` usage output to document all commands and flags.
   - Extend `packages/openspec/src/cli-smoke.test.ts` with mock-HTTP integration tests covering `capacity`, `dispatch --template cross-model-hardening --backend codex --model ... --reviewer-model ...`, fail-closed `approve` (both missing SHA exit 2 and valid SHA-bound POST), and `reject`.
2. **Production Kubernetes Helm Templates (`deploy/k8s/helm/aidevos-open/templates/*` & `packages/sandbox/src/helm-chart.test.ts`)**:
   - Create 5 hardened Helm templates consuming `deploy/k8s/helm/aidevos-open/values.yaml`:
     - `deploy/k8s/helm/aidevos-open/templates/serviceaccount-rbac.yaml`: dedicated `ServiceAccount` (`control-plane` and `worker`), plus least-privilege `Role` & `RoleBinding` granting `worker` ONLY `batch/v1` `jobs` (`create`, `get`, `list`, `watch`, `delete`) and core `pods` / `pods/log` (`get`, `list`, `watch`) in the release namespace.
     - `deploy/k8s/helm/aidevos-open/templates/control-plane-deployment.yaml`: `replicas`, `image`, `AUTH_MODE={{ .Values.controlPlane.authMode }}`, OIDC & KMS env vars, `secretKeyRef` for Postgres/worker-auth/attestation secrets, `runAsNonRoot: true`, `runAsUser: 10001`, `allowPrivilegeEscalation: false`, `capabilities.drop: ["ALL"]`, `readinessProbe` + `livenessProbe` on `/healthz`.
     - `deploy/k8s/helm/aidevos-open/templates/control-plane-service.yaml`: ClusterIP Service exposing `.Values.controlPlane.port`.
     - `deploy/k8s/helm/aidevos-open/templates/worker-deployment.yaml`: `SANDBOX_PROVIDER={{ .Values.worker.sandboxProvider }}`, `K8S_RUNTIME_CLASS={{ .Values.worker.runtimeClassName }}`, `LLM_GATEWAY_ENDPOINT`, `runAsNonRoot: true`, `runAsUser: 10001`, `capabilities.drop: ["ALL"]`, ZERO `docker.sock` hostPath mounts and ZERO `DATABASE_URL` env vars.
     - `deploy/k8s/helm/aidevos-open/templates/networkpolicy-sandbox.yaml`: two `NetworkPolicy` manifests — (a) `aidevos.io/role: verifier` default-deny all egress (`egress: []`), and (b) `aidevos.io/role: agent` egress restricted strictly to DNS + LLM Gateway namespace/ports.
   - Add `packages/sandbox/src/helm-chart.test.ts` verifying all 5 template files exist, enforce `runAsNonRoot: true`, `runAsUser: 10001`, `drop: ["ALL"]` / `- ALL`, zero `docker.sock`, zero `DATABASE_URL` in worker, zero commercialization terms, and clean `helm template` rendering when `helm` is installed on PATH.

## Acceptance Criteria

1. `scripts/aidevos-cli.mjs` supports `capacity`, `approve <runId> [--publish]`, `reject <runId> <reason...>`, and `dispatch` with `--template`, `--backend`, `--model`, and `--reviewer-model` flags, verified by `packages/openspec/src/cli-smoke.test.ts`.
2. `deploy/k8s/helm/aidevos-open/templates/` contains all 5 production-hardened Kubernetes manifests respecting Zero-Secret Sandbox, `uid=10001`, `CapDrop=ALL`, and default-deny verifier `NetworkPolicy`, verified by `packages/sandbox/src/helm-chart.test.ts`.
3. `pnpm build`, `pnpm typecheck`, `pnpm --filter @aidevos-open/openspec test`, and `pnpm --filter @aidevos-open/sandbox test` all pass cleanly.

## Target Paths

- `scripts/aidevos-cli.mjs`
- `packages/openspec/src/cli-smoke.test.ts`
- `deploy/k8s/helm/aidevos-open/templates/serviceaccount-rbac.yaml` (new)
- `deploy/k8s/helm/aidevos-open/templates/control-plane-deployment.yaml` (new)
- `deploy/k8s/helm/aidevos-open/templates/control-plane-service.yaml` (new)
- `deploy/k8s/helm/aidevos-open/templates/worker-deployment.yaml` (new)
- `deploy/k8s/helm/aidevos-open/templates/networkpolicy-sandbox.yaml` (new)
- `packages/sandbox/src/helm-chart.test.ts` (new)

## Verification Commands

- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/openspec test`
- `pnpm --filter @aidevos-open/sandbox test`
