# Design: Batch Wave Partitioning, Bounded Rebase & OpenSpec Archival

1. **Wave Partitioning**: Builds an undirected conflict graph where edges connect specs sharing any normalized `targetPath`. Greedy graph coloring assigns each spec to the lowest wave index containing no conflicting neighbor. Result: zero-conflict specs run in full parallel, conflicting specs sequence automatically.
2. **Bounded Auto-Rebase (`generation + 1`)**: When `target_ref` advances past `base_sha` and native Forge Merge Queue is unavailable or rejects rebase, `planBoundedRebaseGeneration()` checks `rebasesUsed < maxRebases`, marks `oldPrState = 'stale'`, produces `nextGeneration = generation + 1` and `nextSourceRef`, and mandates full re-verification and re-approval.
3. **Post-Merge Lifecycle Archival**: On `review_merged` event, computes canonical `openspec/changes/archive/YYYY-MM-DD-<changeKey>/` destination for follow-up cleanup.
