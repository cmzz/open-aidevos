# Operations & Fault-Injection Gates

## Failure Taxonomy

| Class | Examples | Engine Behavior |
| :--- | :--- | :--- |
| `infra_retryable` | Container start failure, transient network error, `429`, transient `5xx` | Up to 3 attempts with exponential backoff + jitter; respects `Retry-After`; does not consume code rework budget. |
| `verification_failed` | Deterministic test/lint/build/security gate exit code != 0 | Transitions along bounded `failure_loop` (default max 2 per edge, 2 per run), increments `generation`, stops immediately on repeated `(head_sha, gate, failure_fingerprint)`. |
| `policy_denied` | Protected test dir tampering, invalid signature, out-of-scope file edits, quota exceeded | Immediate fail-closed stop with structured diagnostic. |
| `approval_required` | `human_gate` or backend permission escalation | Pauses run in `blocked` without holding a worker slot; approval/denial recorded in `artifacts_evidence` and `audit_events`. |

## Top 5 Release Fault-Injection Gates

Before tagging any production release, verify all five fault-injection scenarios pass with **zero violations**:

1. **Tamper & SHA Drift**: Mutated bundle, missing evidence, stale-generation approval, or remote Forge head drift -> **0 PRs published**.
2. **Stale Worker Lease Fencing**: Kill worker mid-hydrate, mid-verify, and pre-commit -> stale attempt callbacks rejected; orphan containers reaped to **0**.
3. **Forge Timeout Idempotency**: Drop connection after push and after remote PR creation -> **exactly 1** active PR per `(run_id, generation)`.
4. **Concurrency Soak**: 10 concurrent runs (single-node Compose) and 100 concurrent runs (multi-node K8s) with shared resource locks, 429 throttling, and worker restarts -> **0 manual interventions**, **0 budget overruns**.
5. **Enterprise Isolation Audit**: Cross-org RLS denied, custom CA validated, public LLM endpoint blocked, zero Docker/PG/Forge write credentials inside sandboxes.
