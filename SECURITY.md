# Security Policy

## Security invariants

- **Zero-Secret Two-Phase Sandboxes:** hydrate creates a pinned snapshot; agent uses gateway-only networking; verifier receives a read-only candidate bundle.
- **Offline verification:** verifier runs with `--network=none` and read-only inputs.
- **Fail-closed exact-SHA attestation:** evidence, approval, and publication bind to `(org_id, run_id, generation, head_sha, diff_sha)`; mismatches fail closed.
- PostgreSQL uses org-level RLS with `FORCE ROW LEVEL SECURITY`.
- Task containers run as non-root `uid=10001` with `CapDrop=ALL`.

Task sandboxes are forbidden from receiving `DATABASE_URL`, `docker.sock`, attestation signing keys, Forge write tokens, or raw upstream LLM API keys. Provider credentials remain in trusted gateway infrastructure.

## Supported security boundaries

Sandboxed agents and verifiers are untrusted execution environments. Publication occurs only after exact-SHA verification, attestation, and human approval gates succeed.

## Reporting a vulnerability

Report vulnerabilities privately to repository maintainers before opening a public issue. Include the affected component or commit, reproduction steps, impact, and mitigation suggestions; remove secrets and personal data.

Maintainers acknowledge reports within **3 business days**, provide an initial severity assessment within **7 business days**, and aim for a remediation or mitigation plan within **30 calendar days**. Disclosure timing is coordinated with the reporter.
