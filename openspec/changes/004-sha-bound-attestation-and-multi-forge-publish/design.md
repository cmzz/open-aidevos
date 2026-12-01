# Design: SHA-Bound Attestation & Multi-Forge Publisher

## Trusted Publication Pipeline
1. **Recompute & Verify**: Trusted publisher fetches candidate `git bundle` from object store into a temporary scratch dir, recomputes `head_sha` and canonical binary `diff_sha`, and executes `verifyReleaseEligibility()` against DB evidence and `HmacKeyringAttestor`.
2. **Persist Intent**: Inside a DB transaction, insert `pull_requests(state='intent', operation_key, attestation_id, source_ref, target_ref, base_sha, head_sha)`. Unique partial index `prs_one_active` prevents concurrent duplicate intents.
3. **Push Exact Ref**:
   - Read remote `source_ref` via `GitForgeAdapter.readRef`.
   - First push requires remote ref absent (`expected = null`); retry only proceeds if remote ref already equals `head_sha`.
   - Execute `git push` using ephemeral `0o700` `GIT_ASKPASS` helper; strip/redact all credentials from stderr/stdout on failure.
4. **Upsert & Reconcile PR/MR**:
   - Call `GitForgeAdapter.upsertReview` with `operationKey` and structured Proof-of-Work body (Spec link, `source_sha`, `head_sha`, `diff_sha`, gate commands & exit codes, approver).
   - Verify returned `headSha === expectedHeadSha`; write exact-SHA Check Run / Commit Status; transition `pull_requests` to `open` and `runs` to `published`.
   - On HTTP timeout, transition to `reconciling` and reconcile by `(repo, source_ref, target_ref, operation_key)` before allowing any retry.
