# Enterprise deployment

## Identity and tenancy

Production uses `AUTH_MODE=oidc`. Configure issuer, audience, and `OIDC_JWKS_URI`; signing keys are selected by JWT `kid` and can rotate without restarting the control plane. Header or default-organization development fallbacks are unavailable in OIDC mode.

Connect PostgreSQL through an application role with `NOBYPASSRLS`. Org-scoped tables use `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY`, and each transaction sets its org context before reading or writing data.

## Policy and engineering capacity controls

Repository `WORKFLOW.md` may contain an `issue_intake` policy block. Auto-triage is opt-in with `autoTriageOnOpen: false` as the safe default, and `autoOpenSpecPrOnIssueOpen` is always forced to `false`. Explicit maintainer labels or slash commands remain the authorization boundary for Spec authoring. Trusted verification command prefixes and trigger labels are repository policy, never task-sandbox input.

Two-tier FinOps guardrails enforce `tier1TriageTokenCap`, `tier2SpecTokenCap`, `dailyTriageRunCap`, and `maxRequestsPerMinute`. `evaluateTriageCapacityGuard` applies these caps before Forge reads, fan-out, or sandbox creation and rejects exhausted budgets or sliding-window request bursts fail-closed. These values are engineering capacity limits only.

## External issue trackers

`JiraIssueTrackerAdapter` and `LinearIssueTrackerAdapter` implement the read-oriented `IssueTrackerAdapter` contract. Jira and Linear HMAC webhook signatures are verified before ingestion, issue reads are normalized in the control plane, and `postStatusLink` adds a marker-delimited back-link comment. Tokens stay in the trusted control plane and never enter task sandboxes.

Use `planEpicSpecDecomposition` for bounded `1 Issue -> N OpenSpecs` planning. Child `reservedChangeKey` values are deterministic, deduplicated, canonical, no more than 63 characters, and capped at ten specs. All resulting OpenSpecs remain Git-authored and link back to the same tracker intake lineage.

## Attestation and evidence storage

Keep signing material outside worker sandboxes. `ATTESTATION_MODE=kms` selects the Vault Transit backed attestor for enterprise key custody and rotation; local environments can use the HMAC keyring. The `ObjectStore` abstraction supports a shared filesystem and S3-compatible storage with SigV4 requests and SHA-256 read verification.

## Review controls and production Helm

Use repository `CODEOWNERS` together with project approver roles to enforce segregation of duties: authors, operators, and approvers remain distinct for protected changes and exact-SHA publication.

Deploy production workloads from `deploy/k8s/helm/aidevos-open`. Pair the chart with the supplied network policies, private package mirrors and corporate CA mounts, a gateway-only agent network, and offline verifier jobs. Kubernetes jobs can use Kata isolation where the cluster policy requires a stronger boundary.

Task sandboxes never receive `DATABASE_URL`, `docker.sock`, attestation keys, Forge write tokens, or raw upstream LLM keys.
