# Changelog

All notable changes to `aidevos-open` are documented in this file. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and releases follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-02

### Added

- Repo-Native OpenSpec intake with source-repository discovery, linting, sizing, overlap analysis, generation-aware execution, and archive synchronization.
- A canonical 12-table PostgreSQL state store with strict organization-level RLS, append-only evidence and audit records, engineering quotas, resource locks, and fenced task leases.
- Parallel OpenSpec execution across GitHub, GitHub Enterprise, GitLab, and Gitea through the shared `GitForgeAdapter`, with exact-SHA pull request and merge request publication.
- Two-phase sandbox execution with dependency hydration, isolated coding agents, and read-only offline verification across Docker Compose, Kubernetes, and Kata deployment paths.
- Zero-secret agent access through the LLM Gateway, with `codex`, `claude-code`, `opencode`, `internal-cli`, and `demo` coder backends and per-dispatch backend/model selection.
- SHA-bound evidence and attestation covering `org_id`, `run_id`, `generation`, `head_sha`, and `diff_sha`, with fail-closed release eligibility and publication checks.
- The four-screen Fleet Console for Spec Intake, Batch Dispatch, Fleet Tower, and the PR Evidence Cockpit, plus live SSE events and bounded sandbox progress logs.
- Operator tooling through `pnpm cli`, Prometheus metrics, publishing reconciliation, and live multi-instance verification commands.

### Security

- Enforced zero-secret task sandboxes, offline read-only verification, organization-level RLS, OIDC production authentication, and HMAC or KMS-backed attestation boundaries.

### Self-Bootstrapped Milestones

- `019`: Added the enterprise security policy, corrected the Compose quickstart, and introduced documentation regression coverage.
- `020`: Polished Fleet Console badges, sanitized ANSI verification output, and added copy controls for generated files and evidence SHAs.
- `021`: Added worker-authenticated sandbox log ingestion, bounded run-log retrieval, SSE publication, and clean verifier output.
- `022`: Added the live sandbox progress timeline, stale evidence reset, and optional archived-spec filtering.
- `023`: Added automatic archived-spec synchronization and lifecycle cleanup after repository re-sync.
- `024`: Refreshed the open-source README and adapter, enterprise, and operations documentation for `v0.1.0`.
- `025`: Improved worker rolling-restart resilience, unwrapped SSE log envelopes, and completed archive-sync integration coverage.
- `026`: Scoped OpenSpec verification-command extraction to the declared verification section.
- `027`: Added CLI run-status and live sandbox-log commands.
