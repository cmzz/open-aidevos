# Proposal: Multi-PR Batch Wave Planner, Merge Train Coordination, and Bounded Auto-Rebase

## Why
When dispatching 10–50 OpenSpecs simultaneously, naive parallelism creates conflicting PR floods whenever two specs touch shared files, while moving base branches invalidate prior verifications. Teams need automatic wave partitioning, Forge Merge Queue / GitLab Merge Train coordination, bounded `generation + 1` auto-rebase, and post-merge OpenSpec archival.

## What Changes
- Implement `planBatchExecutionWaves()` in `packages/orchestration/src/batch-waves.ts` using conflict-graph coloring over `detectBatchPathOverlaps()` so non-overlapping specs run concurrently in Wave 1 and overlapping specs serialize cleanly into subsequent waves.
- Implement `planBoundedRebaseGeneration()` enforcing a bounded rebase budget (default 1), marking the superseded PR `stale`, bumping `generation + 1`, and invalidating prior approvals/evidence cleanly.
- Implement `buildOpenSpecArchivePath()` (`openspec/changes/archive/YYYY-MM-DD-<changeKey>/`) to close the repo-native OpenSpec lifecycle upon Forge `review_merged` webhook confirmation.

## Blueprint & Benchmark Heritage
- Inherits isolated per-generation candidate ref naming from `aidevos`.
- Absorbs **Spotify Honk** fleet batching, **GitHub Merge Queue / GitLab Merge Trains**, and **Codex Chief Architect's** bounded `generation + 1` rebase discipline.

## Explicit Non-Goals
- No force-pushing over an open PR's `head_sha` without bumping `generation` and re-verifying.

## Target Paths
- `packages/orchestration/src/`
- `packages/forge/src/`
