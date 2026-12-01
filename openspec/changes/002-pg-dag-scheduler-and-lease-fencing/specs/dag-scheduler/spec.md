# Scheduler & Lease Fencing Specification

## ADDED Requirements

### Requirement: Strict Lease Epoch Fencing
Task heartbeats and terminal completions SHALL succeed ONLY when `(org_id, run_id, task_id, generation, lease_epoch, lease_owner)` match the active database row and DB `now() <= lease_until`.

#### Scenario: Stale worker attempts to complete a reclaimed task
- **WHEN** Worker A's lease expires, the reaper re-queues the task, Worker B claims it at `lease_epoch = 2`, and Worker A later submits completion with `lease_epoch = 1`
- **THEN** the Control Plane rejects Worker A's callback with HTTP `409` and leaves Worker B's state untouched.

### Requirement: Parallel Multi-Spec Execution on Shared Base Branch
Independent runs targeting the same repository and `base_branch` SHALL execute concurrently unless they declare a conflicting `resource_locks` key.

#### Scenario: Two specs dispatched against main simultaneously
- **WHEN** two OpenSpecs without shared `resource_locks` are dispatched against `refs/heads/main`
- **THEN** both runs transition to `running` concurrently on distinct candidate refs (`g1`) without serializing behind a repo-wide branch lock.
