# Design: Multi-CLI Fresh-Context & Cross-Model Adversarial Review

1. **Fresh-Context Invocation**: Every task attempt constructs an immutable CLI argv + sanitized env (`stripCrossBackendCredentials`) with explicit `readOnly` mode (`codex exec -s read-only`, `claude -p --permission-mode plan`, `opencode run --readonly`), zero persistent session history, and telemetry disabled.
2. **Cross-Model Separation**: When `requireDifferentBackend = true`, `evaluateCrossModelGate()` fails closed if `reviewerBackend === implementerBackend`.
3. **Structured Review Gate**: Parses fenced/raw JSON findings (`severity: 'blocker' | 'warning' | 'nit'`, `file`, `message`, `scopeCreep`). Any `blocker` finding returns `{ passed: false, reason: 'cross_review_blockers' }`, triggering a bounded `failure_loop` back to the implementer.
