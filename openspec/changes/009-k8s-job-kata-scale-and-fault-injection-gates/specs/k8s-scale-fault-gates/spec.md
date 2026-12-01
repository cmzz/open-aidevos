# K8s/Kata Scale-Out & Fault-Injection Gates Specification

## ADDED Requirements

### Requirement: Hardened Kubernetes Sandbox Jobs
Kubernetes sandbox Jobs SHALL enforce `backoffLimit: 0`, `automountServiceAccountToken: false`, `runAsNonRoot: true`, `runAsUser: 10001`, `capabilities.drop: ["ALL"]`, strict env allowlist, and network-isolation labels.

#### Scenario: Generating an offline verifier K8s Job manifest
- **WHEN** `buildKubernetesSandboxJobManifest` builds a `network = "none"` verifier Job with Kata runtime class
- **THEN** the manifest sets `runtimeClassName: "kata"`, `automountServiceAccountToken: false`, `aidevos-open.network: "none"`, and strips `DATABASE_URL` and Forge secrets.

### Requirement: 100-Concurrency & 5-Gate Release Certification
The release test suite SHALL verify 100 concurrent multi-org runs with zero starvation, zero duplicate PRs, zero unverified publishes, and zero revoked-key acceptances.

#### Scenario: Running 100 concurrent runs under shared locks and worker crashes
- **WHEN** 100 runs across 4 orgs execute with contended `resource_locks`, `429` retries, and simulated worker crashes
- **THEN** all runs reach terminal completion cleanly within quota limits with zero stale-worker overwrites.
