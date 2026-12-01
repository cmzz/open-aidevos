# Multi-PR Batch Waves & Bounded Auto-Rebase Specification

## ADDED Requirements

### Requirement: Conflict-Aware Batch Wave Partitioning
Batch dispatch SHALL group non-overlapping specs into parallel execution waves and separate path-overlapping specs into sequential waves.

#### Scenario: Partitioning 3 specs where 2 overlap on a shared file
- **WHEN** `spec-a` (`src/auth.ts`), `spec-b` (`src/auth.ts`), and `spec-c` (`src/billing.ts`) are planned together
- **THEN** `spec-a` and `spec-c` are placed in Wave 1 (parallel) and `spec-b` is placed in Wave 2.

### Requirement: Bounded Generation-Bumping Rebase
Rebasing a drifted candidate SHALL increment `generation`, mark the superseded PR `stale`, and halt once the rebase budget is exhausted.

#### Scenario: Exhausting rebase budget blocks automatic retry
- **WHEN** `rebasesUsed === maxRebases`
- **THEN** `planBoundedRebaseGeneration` returns `allowed = false` with reason `rebase_budget_exhausted`.
