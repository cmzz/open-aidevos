# Repo-Native OpenSpec Sync Specification

## ADDED Requirements

### Requirement: Repository Directory Discovery
The system SHALL discover OpenSpec changes directly from `openspec/changes/<change-id>/` in a source repository pinned to `source_sha` and SHALL ignore `openspec/changes/archive/`.

#### Scenario: Syncing multiple changes from a repository
- **WHEN** `scanOpenSpecChangesFromDir` scans a repo containing two active changes and one archived change under `openspec/changes/archive/`
- **THEN** exactly the two active changes are returned with deterministic `bundle_sha` and lint reports, and the archived change is excluded.

#### Scenario: Rejecting symlink traversal in spec directory
- **WHEN** an `openspec/changes/<id>/` folder contains a symlink pointing outside the change directory
- **THEN** the scanner rejects that change with `SYMLINK_ESCAPE_FORBIDDEN` and never reads the target file.

### Requirement: Immutable Spec Revisions
Frozen specs SHALL NOT be mutated in place when updated in Git.

#### Scenario: Updating an OpenSpec in Git creates revision N+1
- **WHEN** a change at `revision = 1` is modified and pushed at a new `source_sha` with a different `bundle_sha`
- **THEN** the sync creates `revision = 2` while preserving `revision = 1` intact for auditability of prior runs.
