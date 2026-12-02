# Enterprise deployment

## Identity and tenancy

Production uses `AUTH_MODE=oidc`. Configure issuer, audience, and `OIDC_JWKS_URI`; signing keys are selected by JWT `kid` and can rotate without restarting the control plane. Header or default-organization development fallbacks are unavailable in OIDC mode.

Connect PostgreSQL through an application role with `NOBYPASSRLS`. Org-scoped tables use `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY`, and each transaction sets its org context before reading or writing data.

## Attestation and evidence storage

Keep signing material outside worker sandboxes. `ATTESTATION_MODE=kms` selects the Vault Transit backed attestor for enterprise key custody and rotation; local environments can use the HMAC keyring. The `ObjectStore` abstraction supports a shared filesystem and S3-compatible storage with SigV4 requests and SHA-256 read verification.

## Review controls and production Helm

Use repository `CODEOWNERS` together with project approver roles to enforce segregation of duties: authors, operators, and approvers remain distinct for protected changes and exact-SHA publication.

Deploy production workloads from `deploy/k8s/helm/aidevos-open`. Pair the chart with the supplied network policies, private package mirrors and corporate CA mounts, a gateway-only agent network, and offline verifier jobs. Kubernetes jobs can use Kata isolation where the cluster policy requires a stronger boundary.

Task sandboxes never receive `DATABASE_URL`, `docker.sock`, attestation keys, Forge write tokens, or raw upstream LLM keys.
