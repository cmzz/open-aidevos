# Enterprise Pluggable Adapters

All five enterprise integration boundaries are defined in `packages/contracts`:

## 1. `GitForgeAdapter` (`packages/forge`)
Supported Forge targets in v0.1:
- **GitHub (`github`)** — `github.com` REST API + Merge Queue + Check Runs
- **GitHub Enterprise (`ghe`)** — Custom `forge_instance` base URL (`/api/v3`), corporate CA, GitHub App / PAT via trusted broker
- **GitLab (`gitlab`)** — GitLab SaaS & Self-Managed (`/api/v4`), Merge Requests, Commit Status, Merge Trains (`POST .../merge` / auto-merge)
- **Gitea (`gitea`)** — Self-contained local quickstart Forge

All adapters enforce:
- Explicit expected-ref push (`pushExact`) with zero token leakage in CLI args or logs (`GIT_ASKPASS` + redaction)
- Idempotent `upsertReview` keyed by `operationKey` and verified via read-back of remote `headSha`

## 2. `CoderBackendAdapter` (`packages/coder`)
Pluggable headless CLI / protocol adapters (`claude-code`, `codex`, `opencode`, `internal-cli`, `acp`, `demo`) with strict cross-backend credential environment stripping so one backend never inherits another backend's secrets.

## 3. `LLMGatewayConfig` (`packages/llm-gateway`)
Routes all model traffic through an enterprise gateway (`openai-compatible`, `anthropic-compatible`, `internal`) using OIDC workload identity, proxy-injected API keys, or custom headers. Supports custom CA bundle mounts, HTTP/HTTPS proxy + `noProxy`, and `air_gapped` mode (blocking public endpoints and CLI telemetry).

## 4. `SandboxProvider` (`packages/sandbox`)
Two-phase interface (`hydrate`, `start`, `observe`, `listManaged`, `terminate`). v0.1 ships `DockerSandboxProvider` (non-root `10001:10001`, `CapDrop: ALL`, `no-new-privileges`, strict env allowlist); v1.0 swaps seamlessly to Kubernetes Jobs (`backoffLimit: 0`) / Kata / Firecracker.

## 5. `Attestor` (`packages/evidence`)
Signs and verifies canonical delivery payloads (`head_sha`, `diff_sha`, spec/template digests, gate reports, approval IDs) with `keyId` rotation. Supports local HMAC (env/FD) and enterprise KMS/HSM backends.
