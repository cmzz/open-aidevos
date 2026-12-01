# Spec: Git-Pinned Sync & Sandboxed Coder/Verifier

## Scenario: Agent runs strictly inside gateway-only sandbox
- WHEN a worker claims an `agent` task
- THEN it MUST launch an isolated `gateway-only` container with zero DB/Docker/Forge/Attestation secrets and never execute model code inside the worker process.

## Scenario: Lease loss aborts running sandbox immediately
- WHEN `/api/v1/worker/heartbeat` returns HTTP `409`
- THEN the worker MUST terminate the active sandbox container and skip reporting completion.
