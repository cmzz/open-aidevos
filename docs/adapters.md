# Adapters and execution boundaries

`aidevos-open` keeps protocol-specific code behind typed adapter interfaces.

## Forge adapters and managed mirrors

`GitForgeAdapter` supports:

- **GitHub** (`github`) with checks, pull requests, and merge queues.
- **GitHub Enterprise (GHE)** (`ghe`) with a configured enterprise API base URL and corporate CA.
- **GitLab** (`gitlab`) for SaaS or self-managed instances, merge requests, statuses, and merge trains.
- **Gitea** (`gitea`) for a self-contained local forge and demos.

The worker automatically maintains bare Git mirrors under `MIRROR_ROOT`, fetches pinned source revisions, and performs exact-ref operations without exposing write credentials to task sandboxes. Configure `ALLOWED_FORGE_INSTANCES` to restrict accepted forge hosts and prevent unintended credential routing. Push and review operations are idempotent and read back the remote SHA before publication.

## Coder backends and feedback

The `CoderBackendAdapter` supports `codex`, `claude-code`, `opencode`, `internal-cli`, and `demo`. Set `INTERNAL_CLI_CMD` when using the internal CLI. Screen 2 allows a per-run Backend/Model override; the selected process receives only its own credential environment.

Every agent receives the repository `WORKFLOW.md` policy. Verification failures are fed back into the next bounded attempt with the generation advancing from `g1` to `g2` (and so on); stale evidence and approvals are invalidated when generation changes.

## Zero-secret LLM Gateway

`deploy/compose/demo-gateway.mjs` is a reverse proxy for OpenAI-compatible and Anthropic-compatible upstreams. It keeps upstream keys outside agent containers, supports a keyless host-router bridge for local development, and accepts a model override while preserving the selected backend contract. Corporate deployments can add custom CA and proxy settings through the gateway configuration.

## Two-phase sandboxes

Hydration installs dependencies with lifecycle hooks disabled (`--ignore-scripts`) and records an immutable snapshot. The agent then runs in a restricted gateway-only network. The independent verifier runs in Docker or a Kubernetes/Kata job with `:ro` candidate input and `--network=none`; it builds an ephemeral `/tmp/verify-work` overlay for generated files, recomputes canonical `diff_sha`, and cannot reach PostgreSQL, Docker, a Forge, or the public network.
