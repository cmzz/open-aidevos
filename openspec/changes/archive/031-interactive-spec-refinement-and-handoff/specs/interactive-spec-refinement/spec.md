# Spec: Interactive Spec Clarification, Cross-Model Review & Landing Proof

### Scenario: Clarification resume requires maintainer confirmation and respects turn cap
- WHEN an intake is in `awaiting_clarification`, an external reporter replies, and a verified maintainer posts `/aidevos clarify-ok` while `clarifications_left > 0`
- THEN `clarifications_left` decrements by 1 and authoring resumes with the snapshotted answer; when `clarifications_left === 0`, further loops fail closed cleanly.

### Scenario: Superseding Spec PR revision replaces `g1` cleanly and fences stale workers
- WHEN a maintainer posts `/aidevos revise` on an open `g1` Spec PR
- THEN Control Plane closes `g1` PR (`stale`), increments `generation` to `2`, fences any late `g1` worker heartbeats, and publishes a newly attested `g2` Spec PR incorporating the review feedback.

### Scenario: Tampered squash merge fails Landing Proof closed
- WHEN a Spec PR is merged to `defaultBranch` at commit `M` whose `openspec/changes/<key>/**` content differs from the attested `bundle_sha`
- THEN Landing Proof verification fails closed, blocks automatic `specs` freeze and `aidevos/auto-impl` dispatch, and records a tamper audit event.

### Scenario: Cross-model adversarial spec review catches root-cause divergence
- WHEN `spec_cross_review` (alternate read-only backend) flags a blocking root-cause or invariant violation
- THEN the workflow takes the bounded `failure_loop` back to `author_spec` with the structured critique before publishing any Draft Spec PR.
