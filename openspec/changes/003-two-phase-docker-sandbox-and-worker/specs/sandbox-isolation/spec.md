# Two-Phase Docker Sandbox & Anti-Reward-Hacking Specification

## ADDED Requirements

### Requirement: Full Agent and Verifier Container Isolation
Both `agent` and `script` verifier tasks SHALL execute inside ephemeral non-root Docker containers with `CapDrop: ALL`, `no-new-privileges:true`, strict env allowlist, and zero Postgres, Docker socket, or Forge write credentials.

#### Scenario: Verifier runs strictly offline
- **WHEN** a `script` verification task executes
- **THEN** the container runs with `networkMode = "none"`, cannot resolve or reach external hosts, and fails closed on any non-zero or missing exit code.

### Requirement: Immutable Path & Write-Scope Enforcement
The verifier preamble SHALL evaluate changed files against `immutablePaths` and `allowedWriteGlobs` before trusting test exit codes.

#### Scenario: Agent tampers with protected CI or test files
- **WHEN** a candidate commit modifies a path listed in `immutablePaths`
- **THEN** the task fails immediately with `policy_denied` and does not advance to human approval or PR publication.
