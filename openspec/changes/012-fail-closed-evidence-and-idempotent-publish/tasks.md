# Tasks: 012 Fail-Closed Evidence & Idempotent Publish

- [ ] Make `pushCandidateBundleExact` fail-closed on non-file/missing URIs and fix Gitea idempotent `upsertReview` + webhook instance parsing
- [ ] Enforce strict `(org_id, run_id, generation, head_sha, diff_sha)` binding on verification reports and real template/policy/toolchain digests
- [ ] Add pluggable `ObjectStore` (shared volume + S3/MinIO) replacing `memory://` URIs
- [ ] Persist `artifacts_evidence` and `pull_requests` (`intent -> reconciling -> open`) in Postgres with recoverable publish reconciliation
- [ ] Verify with `pnpm typecheck && pnpm test && pnpm build`
