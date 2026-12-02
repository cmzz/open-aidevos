# Proposal: Fleet Console UX Polish, Badge Layout Fix & ANSI Log Sanitization

## Context
Live browser dogfooding of `aidevos-open` Fleet Console (`apps/web`) uncovered three high-visibility UI polish issues:
1. On **Screen 1 (Spec Intake)**, `.badge` status pills (`FROZEN · r1 · S`) lack `white-space: nowrap; flex-shrink: 0;`, causing them to wrap vertically into distorted circles next to long OpenSpec change keys.
2. On **Screen 4 (PR Evidence Cockpit)**, Vitest and CLI output captured in verification gate logs contains raw ANSI color escape sequences (such as `\u001b[32m✓\u001b[39m`), rendering noisy control codes in `<pre>` blocks.
3. Operators reviewing compiled OpenSpec drafts in Screen 1 (`+ Compile Issue`) and verified commit SHAs in Screen 4 need quick one-click copy buttons for smooth repo-native workflows.

## Scope & Target Paths
- `apps/web/src/styles.css`
- `apps/web/src/log-format.ts`
- `apps/web/src/App.tsx`

## Acceptance Criteria
1. `.badge` in `apps/web/src/styles.css` sets `white-space: nowrap`, `flex-shrink: 0`, and `align-self: flex-start` (or vertical centering) so badges never wrap into circles on any screen; card header rows add `gap: 8px; align-items: flex-start;` where needed.
2. `apps/web/src/log-format.ts` exports a clean, well-typed pure function `stripAnsiCodes(text: string): string` that removes standard ANSI CSI/OSC escape sequences while preserving line breaks and indentation.
3. `apps/web/src/App.tsx` applies `stripAnsiCodes(...)` when rendering Screen 4 verification gate logs and cross-model review logs.
4. `apps/web/src/App.tsx` adds concise one-click `Copy` buttons (using `navigator.clipboard?.writeText(...)` with subtle banner feedback) for:
   - Each compiled file in Screen 1's `+ Compile Issue` preview;
   - The `HEAD` commit SHA in Screen 4's header.
5. `pnpm --filter @aidevos-open/web typecheck` and `pnpm --filter @aidevos-open/web build` both pass cleanly with zero warnings or errors.

## Verification Commands
- `pnpm --filter @aidevos-open/web typecheck`
- `pnpm --filter @aidevos-open/web build`
