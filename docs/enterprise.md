# Enterprise Deployment Guide

## Security & Zero-Trust Checklist

1. **Authentication (`AUTH_MODE=oidc`)**:
   - Production MUST run with `AUTH_MODE=oidc`. Dev header fallbacks (`x-org-id`, `default`) are rejected outside loopback dev mode.
   - Map OIDC group claims to `orgs` and project roles (`viewer`, `operator`, `approver`, `org_admin`).
2. **PostgreSQL Row-Level Security (RLS)**:
   - Run the application using a non-superuser role without `BYPASSRLS`.
   - Every request sets `SET LOCAL app.org_id = '<org_uuid>'` inside its transaction.
3. **Corporate CA & Private Package Mirrors**:
   - Mount internal root CAs read-only (`NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`, `REQUESTS_CA_BUNDLE`) into hydration and agent containers.
   - Configure internal npm/PyPI/Maven/Go mirrors in project `settings.registries`; default hydration disables package install lifecycle scripts.
4. **Network Isolation**:
   - Control Plane & Worker run on the internal management network.
   - Agent containers attach only to a restricted egress network (`gateway-only`) enforced via Docker internal network or Kubernetes `NetworkPolicy` (see `deploy/k8s/network-policy.yaml`).
   - Verification containers run with `--network=none`.
5. **Attestation Key Custody**:
   - Keep attestation signing keys on the Control Plane / KMS side — never mount them into Worker task sandboxes. Rotate via `keyId` keyring.
