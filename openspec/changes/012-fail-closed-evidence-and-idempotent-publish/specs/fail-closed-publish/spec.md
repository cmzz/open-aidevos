# Spec: Fail-Closed Evidence & Idempotent Publish

## Scenario: Unsupported bundle URI fails closed
- WHEN `pushCandidateBundleExact` receives a non-`file://` or missing bundle path
- THEN it MUST throw an explicit error and NEVER silently return success.

## Scenario: Gitea PR upsert is idempotent across retries
- WHEN `GiteaForgeAdapter.upsertReview` is retried after a timeout for an already-open `(sourceRef, targetRef)` PR
- THEN it MUST return the existing PR without creating a duplicate PR.
