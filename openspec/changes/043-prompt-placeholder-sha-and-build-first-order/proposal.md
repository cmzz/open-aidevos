# OpenSpec Change: 043-prompt-placeholder-sha-and-build-first-order

## Why

Auditing our first live end-to-end Gitea Issue -> Triage Card -> Draft OpenSpec PR run (`demo/aidevos-open#41` -> PR #43) uncovered two subtle prompt-contract bugs in `packages/issue-intake/src/profile.ts`:

1. **`buildInvestigatePrompt` embedded the live `${baseSha}` inside its example JSON block**: When `codex exec` echoes the prompt in stdout, that literal example block (`"summary": "Concise evidence-grounded summary"`, `"citations": ["path/to/file.ext:line"]`) has the exact real `baseSha` and can accidentally pass `parseTriageReportOutput`'s schema + `expectedBaseSha` check if the model omits or wraps its final JSON differently. Using a clearly invalid placeholder (`"<40-hex-base-sha>"`) inside the prompt example guarantees `parseTriageReportOutput` can **never** match an echoed prompt template.
2. **`buildAuthorSpecPrompt` did not instruct agents to place `pnpm build` before `pnpm typecheck` and `pnpm test` in `## Verification Commands`**: Because offline `--network=none :ro` verification containers run against a cold git checkout with no prebuilt `dist/` directories, placing `pnpm typecheck` before `pnpm build` fails on workspace type references. Explicitly stating build-first command ordering makes AI-authored OpenSpecs pass downstream implementation verification on `g1`.

## What Changes

1. **`packages/issue-intake/src/profile.ts`**:
   - In `buildInvestigatePrompt`:
     - Keep the instruction stating the exact target `baseSha` value (`${baseSha}`), but in the illustrative fenced JSON example block replace `"baseSha": "${baseSha}"` with `"baseSha": "<40-hex-base-sha>"` so an echoed prompt example can never satisfy `expectedBaseSha` validation.
   - In `buildAuthorSpecPrompt`:
     - Explicitly require `## Verification Commands` to order `pnpm build` **before** `pnpm typecheck` and `pnpm test` (e.g., `pnpm build`, then `pnpm typecheck`, then `pnpm test`) so cold read-only verification containers compile workspace declarations before typechecking and testing.
2. **`packages/issue-intake/src/triage-templates.test.ts`**:
   - Assert `buildInvestigatePrompt` uses `"baseSha": "<40-hex-base-sha>"` inside the JSON example block (and does NOT embed `"baseSha": "${baseSha}"` inside the JSON example) while still telling the agent the exact `baseSha` in the contract bullet.
   - Assert `buildAuthorSpecPrompt` explicitly requires `pnpm build` before `pnpm typecheck` and `pnpm test`.
3. **`apps/worker/src/issue-roles.test.ts`**:
   - Add a regression test passing `buildInvestigatePrompt({ baseSha: 'abc123', ... })` followed by non-JSON prose to `parseTriageReportOutput(stdout, 'abc123')` and verifying it **fails closed** (does NOT match the prompt's own JSON example!).

## Acceptance Criteria

1. `buildInvestigatePrompt` uses `"baseSha": "<40-hex-base-sha>"` inside the example JSON block so `parseTriageReportOutput(buildInvestigatePrompt({ baseSha }), baseSha)` fails closed instead of matching the prompt example.
2. `buildAuthorSpecPrompt` explicitly requires ordering `pnpm build` before `pnpm typecheck` and `pnpm test` in `## Verification Commands`.
3. Regression tests in `packages/issue-intake/src/triage-templates.test.ts` and `apps/worker/src/issue-roles.test.ts` verify both contracts.
4. `pnpm build`, `pnpm typecheck`, `pnpm --filter @aidevos-open/issue-intake test`, and `pnpm --filter @aidevos-open/worker test` pass cleanly.

## Target Paths

- `packages/issue-intake/src/profile.ts`
- `packages/issue-intake/src/triage-templates.test.ts`
- `apps/worker/src/issue-roles.test.ts`

## Verification Commands

- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/issue-intake test`
- `pnpm --filter @aidevos-open/worker test`
