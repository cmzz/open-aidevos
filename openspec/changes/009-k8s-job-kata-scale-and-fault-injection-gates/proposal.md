# Proposal: Kubernetes Job / Kata Scale-Out, KMS Attestation, Helm Chart, and 5-Scenario Fault-Injection Gates

## Why
To move from single-node Compose pilots (10 concurrent runs) to multi-team enterprise production (50–100+ concurrent OpenSpecs), `aidevos-open` requires a hardened Kubernetes Job / Kata `SandboxProvider`, asymmetric KMS/HSM attestation with key revocation, multi-language sandbox base images, an enterprise Helm chart, and automated release certification against all 5 Codex fault-injection gates.

## What Changes
- Implement `KubernetesJobSandboxProvider` and `buildKubernetesSandboxJobManifest()` (`backoffLimit: 0`, `RuntimeClass: kata`, `automountServiceAccountToken: false`, non-root `10001:10001`, `CapDrop: ALL`, `NetworkPolicy` isolation labels) in `packages/sandbox/src/k8s-provider.ts`.
- Implement `EcdsaKmsAttestor` (`ECDSA-P256-SHA256`, `keyId` rotation + revocation list) in `packages/evidence/src/kms-attestor.ts`.
- Add multi-language non-root sandbox Dockerfiles (`python`, `go`, `jvm`) and production Helm chart under `deploy/k8s/helm/aidevos-open/`.
- Implement the automated 5-scenario Codex Fault-Injection Certification & 100-concurrency soak suite (`apps/control-plane/src/fault-injection-gates.test.ts`).

## Blueprint & Benchmark Heritage
- Completes the pluggable 4-method `SandboxProvider` boundary carried forward from `aidevos`.
- Delivers K8s/Kata isolation and KMS attestation fully open-source under Apache-2.0, certified by the 5 Codex release gates.

## Explicit Non-Goals
- No SaaS multi-tenant public cloud billing or self-signup.

## Target Paths
- `packages/sandbox/src/`
- `packages/evidence/src/`
- `deploy/images/`
- `deploy/k8s/`
- `apps/control-plane/src/`
