# Proposal: Fleet Console Screen 1 Tracker Source Badges, Clarification Counters & `1 -> N` Epic Lineage (Wave 9-2b)

## Why
With Wave 8 clarification/supersession (`031b`) and Wave 9 Jira/Linear connectors & `1 Issue -> N OpenSpecs` decomposition (`032a`, `032b`) landing, operators inspecting Fleet Console Screen 1 (`Issue Pipeline`) need immediate visual indicators for intake source (`FORGE` / `JIRA` / `LINEAR`), remaining clarification turns, Spec PR revision generation, and decomposed `1 -> N` child OpenSpecs while keeping strictly 4 top-level screens.

## What Changes
- **Pure Display Helpers (`apps/web/src/issue-pipeline.ts`, `apps/web/src/issue-pipeline.test.ts`)**:
  - Export `formatIssueSourceBadge(sourceKind?: string): 'FORGE' | 'JIRA' | 'LINEAR'`.
  - Export `extractDecomposedChangeKeys(metadata?: Record<string, unknown>): string[]` returning deduplicated child OpenSpec change keys from `metadata.decomposedChangeKeys`.
  - Export `extractSpecRevisionGeneration(metadata?: Record<string, unknown>): number | null` reading `metadata.nextGeneration` or `metadata.specGeneration` when present.
  - Add thorough Vitest unit tests in `apps/web/src/issue-pipeline.test.ts`.
- **Screen 1 Issue Pipeline Card Enrichment (`apps/web/src/App.tsx`, `apps/web/src/styles.css`)**:
  - Render source badge (`FORGE` / `JIRA` / `LINEAR`), `Clarifications left: N` pill when `phase === 'awaiting_clarification'`, `Spec PR gN` pill when a revision generation is recorded, and compact `1 -> N` child OpenSpec chips when `decomposedChangeKeys` is non-empty (linking visually to matching frozen specs in the project).
  - Strictly preserve the 4 top-level Fleet Console screens.

## Target Paths
- `apps/web/src/issue-pipeline.ts`
- `apps/web/src/issue-pipeline.test.ts`
- `apps/web/src/App.tsx`
- `apps/web/src/styles.css`

## Acceptance Criteria
- Screen 1 `Issue Pipeline` cards cleanly render `FORGE`/`JIRA`/`LINEAR` source badges, clarification-turn pills, Spec PR generation badges, and `1 -> N` decomposed child OpenSpec chips without adding a 5th screen.
- `apps/web` build, typecheck, and Vitest unit tests pass cleanly.

## Verification Commands
- `pnpm --filter @aidevos-open/contracts build`
- `pnpm --filter @aidevos-open/web build`
- `pnpm --filter @aidevos-open/web typecheck`
- `pnpm --filter @aidevos-open/web test`
