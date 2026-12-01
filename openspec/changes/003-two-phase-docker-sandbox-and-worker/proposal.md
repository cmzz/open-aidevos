# Proposal: Two-Phase Zero-Secret Docker Sandbox, Worker Runtime, and Anti-Reward-Hacking Guard

## Why
In the blueprint repo, only verification scripts ran inside Docker while coding agents still executed on the control-plane host. For enterprise security and trustworthy results, BOTH coding agents AND independent verifiers must execute inside ephemeral, zero-secret sandboxes with strict anti-test-tampering enforcement.

## What Changes
- Implement `DockerSandboxProvider` in `packages/sandbox` over Docker Engine API supporting the two-phase lifecycle:
  1. `hydrate()`: controlled egress to internal package mirrors with `--ignore-scripts`, producing an immutable dependency snapshot.
  2. `start()`: `agent` runs on `gateway-only` internal network; `verifier` runs on `--network=none` against a read-only candidate `git bundle`.
- Wire `apps/worker` to poll leased tasks, maintain per-repo bare Git mirrors (serialized fetch/GC), export clean candidate bundles (stripping temporary files and rejecting empty diffs), and run orphan container reconciliation by `aidevos-open.worker_id` labels.
- Implement **Anti-Reward-Hacking Diff Policy Guard**: fail closed if an agent modifies protected/immutable test paths or CI workflows without explicit OpenSpec authorization, or drops test assertions / writes malicious `.git/config` or Git hooks (CBSE defense).

## Blueprint & Benchmark Heritage
- Inherits `Hydrate-then-Isolate` Docker hardening (`uid=10001`, `CapDrop: ALL`, `no-new-privileges`, env allowlist, orphan reaper) and PG-free worker posture from `aidevos`.
- Absorbs **GitLab Duo SRT** default-deny egress discipline and **Thoughtworks Radar / EvilGenie** immutable test-dir anti-reward-hacking controls.

## Explicit Non-Goals
- No `simulatorCloudProvider` registered in production code.
- No Kubernetes Job provider yet (Wave 3 `009`).

## Target Paths
- `packages/sandbox/src/`
- `packages/coder/src/`
- `apps/worker/src/`
- `deploy/images/`
