# Design: K8s/Kata Sandbox, KMS Attestation & 5 Fault-Injection Gates

1. **Kubernetes Job Isolation**: Every task attempt maps to a deterministic `batch/v1` Job (`backoffLimit: 0`, `restartPolicy: Never`, `automountServiceAccountToken: false`, `runtimeClassName: kata`). `NetworkPolicy` selectors restrict `agent` Pods strictly to DNS + Enterprise LLM Gateway and block all egress for `verifier` Pods (`network=none`).
2. **Asymmetric KMS Attestation**: `EcdsaKmsAttestor` supports external KMS/HSM signing delegates and verifies `ECDSA-P256-SHA256` envelopes against registered public keys while rejecting revoked `keyId`s fail-closed.
3. **5-Scenario Certification Suite**: Runs automated assertions for tamper/SHA drift, lease fencing & orphan GC, Forge timeout idempotency, 100-concurrency multi-org fair soak, and zero-trust isolation.
