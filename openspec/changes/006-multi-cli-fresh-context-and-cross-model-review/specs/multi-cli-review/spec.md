# Multi-CLI Fresh-Context & Cross-Model Review Specification

## ADDED Requirements

### Requirement: Cross-Model Reviewer Independence
Cross-model adversarial review gates SHALL enforce backend separation when configured and SHALL block merge progression whenever any `blocker` finding is reported.

#### Scenario: Blocking self-review or blocker findings
- **WHEN** an adversarial review runs with `requireDifferentBackend = true` and uses the same backend as implementation, OR reports at least one `blocker` finding
- **THEN** `evaluateCrossModelGate` returns `passed = false` fail-closed.
