# Spec: requirement-delivery-core

## ADDED Requirements

### Requirement: Immutable Requirement Snapshots & Revision-Bound Confirmations
The platform SHALL store product requirements and immutable snapshots under PostgreSQL `FORCE ROW LEVEL SECURITY` with append-only triggers, idempotent `requestId` publishing, CAS `baseSnapshotId` concurrency control, and automatic confirmation reset on new snapshots.

#### Scenario: Publishing a new snapshot resets confirmation and enforces CAS
- **GIVEN** a requirement with confirmed snapshot `S1`
- **WHEN** a new snapshot `S2` is published with `baseSnapshotId = S1` and a fresh `requestId`
- **THEN** `latest_snapshot_id` advances to `S2` and `confirmed_snapshot_id` resets to `null`
- **AND** publishing with stale `baseSnapshotId != S2` fails with a conflict error
- **AND** replaying the same `requestId` with the same `snapshotSha` returns `S2` idempotently while a different `snapshotSha` fails with conflict.

### Requirement: Section Comments & Defect Attachments Guardrails
The platform SHALL isolate requirement comments from code `review_comments`, enforce single-level replies on section comments only, and cap defect image attachments at 8 items transactionally.

#### Scenario: Ninth defect attachment is rejected transactionally
- **GIVEN** a defect with 8 existing attachments
- **WHEN** a client attempts to append a 9th attachment
- **THEN** the repository rejects the operation without mutating persisted attachments.
