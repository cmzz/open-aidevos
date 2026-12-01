# Design: Fail-Closed Evidence & Idempotent Forge Publish

## Failure Modes & Recovery
- Approval persists `approval` evidence and `pull_requests(state='intent')` before touching any remote Forge.
- If push or `upsertReview` times out, the persisted `intent`/`reconciling` record is retried idempotently by looking up existing open PR/MR for `(sourceRef, targetRef)` and verifying remote `head_sha === expectedHeadSha` before writing the attested Check.
- `ObjectStore` verifies SHA-256 content digests on every read and write.
