# Spec: Durable PG Control Plane & Worker Auth

## Scenario: Unauthenticated worker request in OIDC mode
- WHEN a request hits `POST /api/v1/worker/claim` in `AUTH_MODE=oidc` without a valid `Authorization: Bearer <WORKER_AUTH_TOKEN>`
- THEN the control plane MUST reject it with HTTP `401`.

## Scenario: Worker cannot claim system publish tasks
- WHEN a run has a `ready` task of kind `system` (`publish`)
- THEN `POST /api/v1/worker/claim` MUST return `{ claimed: null }` and NEVER lease the `system` task to a worker.

## Scenario: Verifier script cannot alter candidate SHA or omit exitCode
- WHEN a `script` task calls `/api/v1/worker/complete` with `status: 'succeeded'` and either a mismatched `headSha`/`diffSha` or missing `exitCode`
- THEN the control plane MUST reject the transition fail-closed and MUST NOT advance the run to `awaiting_review`.

## Scenario: Stale PR coexists with next-generation PR intent
- WHEN generation 1 PR is marked `stale` during bounded rebase
- THEN PostgreSQL MUST allow inserting generation 2 PR in state `intent` for the same `(org_id, run_id)` while still preventing two concurrent `open` PRs.
