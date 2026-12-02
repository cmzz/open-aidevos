# Adapters and execution boundaries

`aidevos-open` keeps protocol-specific code behind typed adapter interfaces.

## Forge adapters and managed mirrors

`GitForgeAdapter` supports:

- **GitHub** (`github`) with checks, pull requests, and merge queues.
- **GitHub Enterprise (GHE)** (`ghe`) with a configured enterprise API base URL and corporate CA.
- **GitLab** (`gitlab`) for SaaS or self-managed instances, merge requests, statuses, and merge trains.
- **Gitea** (`gitea`) for a self-contained local forge and demos.

The worker automatically maintains bare Git mirrors under `MIRROR_ROOT`, fetches pinned source revisions, and performs exact-ref operations without exposing write credentials to task sandboxes. Configure `ALLOWED_FORGE_INSTANCES` to restrict accepted forge hosts and prevent unintended credential routing. Push and review operations are idempotent and read back the remote SHA before publication.

## Read-only issue tracker adapters

`IssueTrackerAdapter` is intentionally separate from `GitForgeAdapter`. Its `kind` is `jira` or `linear`, and its contract provides fail-closed `verifyWebhook`, normalized `readIssue`, and marker-delimited `postStatusLink` operations. `JiraIssueTrackerAdapter` verifies HMAC-SHA256 webhook signatures, reads `/rest/api/3/issue/:key`, and posts a status-link comment. `LinearIssueTrackerAdapter` verifies the `linear-signature` HMAC-SHA256 header, reads issues through GraphQL, and creates the same marker-delimited status-link comment.

Tracker credentials remain in the trusted control plane. Agent and verifier sandboxes never receive Jira or Linear tokens. Git remains the sole source of truth for OpenSpecs: tracker records feed intake and back-links, while every OpenSpec draft is authored and published through `GitForgeAdapter`.

`planEpicSpecDecomposition` plans deterministic `1 Issue -> N OpenSpecs` child `reservedChangeKey` entries. It deduplicates canonical keys, keeps each key at or below 63 characters, and caps a plan at ten child specs so one tracker Epic can map to a bounded multi-spec wave.

## WORKFLOW.md issue intake policy

The optional `issue_intake` section or fenced block in `WORKFLOW.md` configures `autoTriageOnOpen`, `allowedTriggerLabels`, `commandPrefix`, `trustedVerificationCommandPrefixes`, `tier1TriageTokenCap`, `tier2SpecTokenCap`, `dailyTriageRunCap`, and `maxRequestsPerMinute`. Missing or invalid values use safe defaults. `autoTriageOnOpen` defaults to `false`; `autoOpenSpecPrOnIssueOpen` is always forced to `false`, so opening an issue can never by itself open a Spec PR.

`evaluateTriageCapacityGuard` checks the daily triage run ceiling, Tier-1 triage and Tier-2 spec token caps, and the sliding-window pre-fanout request limit before fan-out. Exhausted capacity fails closed. These FinOps guardrails are engineering capacity controls only.

## Coder backends and feedback

The `CoderBackendAdapter` supports `codex`, `claude-code`, `opencode`, `internal-cli`, and `demo`. Set `INTERNAL_CLI_CMD` when using the internal CLI. Screen 2 allows a per-run Backend/Model override; the selected process receives only its own credential environment.

Every agent receives the repository `WORKFLOW.md` policy. Verification failures are fed back into the next bounded attempt with the generation advancing from `g1` to `g2` (and so on); stale evidence and approvals are invalidated when generation changes.

## Zero-secret LLM Gateway

`deploy/compose/demo-gateway.mjs` is a reverse proxy for OpenAI-compatible and Anthropic-compatible upstreams. It keeps upstream keys outside agent containers, supports a keyless host-router bridge for local development, and accepts a model override while preserving the selected backend contract. Corporate deployments can add custom CA and proxy settings through the gateway configuration.

## Two-phase sandboxes

Hydration installs dependencies with lifecycle hooks disabled (`--ignore-scripts`) and records an immutable snapshot. The agent then runs in a restricted gateway-only network. The independent verifier runs in Docker or a Kubernetes/Kata job with `:ro` candidate input and `--network=none`; it builds an ephemeral `/tmp/verify-work` overlay for generated files, recomputes canonical `diff_sha`, and cannot reach PostgreSQL, Docker, a Forge, or the public network.
