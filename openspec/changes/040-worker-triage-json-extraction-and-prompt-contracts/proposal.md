# OpenSpec Change: 040-worker-triage-json-extraction-and-prompt-contracts

## Why

Live end-to-end dogfooding of Gitea Issue #37 (`investigate` on `codex exec` + `1zheai/mimo-v2.6-pro`) revealed two real-world integration defects between the coding CLI runtime and our `investigate` / `author_spec` roles:

1. **`buildInvestigatePrompt` in `packages/issue-intake/src/profile.ts` does not specify the required JSON schema**: It asks for classification, confidence, questions, and citations in prose, without instructing the agent to output a JSON `TriageReport` object containing `baseSha`, `classification`, `confidence`, `summary`, `citations`, and `clarifyingQuestions`.
2. **`parseTriageReportOutput` in `apps/worker/src/issue-roles.ts` rejects real CLI stdout**: Real coding CLIs (`codex exec`, `claude`, `opencode`) emit headers, tool traces, and token footers around the final assistant message. Anchoring the fenced-JSON regex to `^...$` causes valid JSON `TriageReport` objects embedded in CLI stdout to fail with `Malformed TriageReport output: output is not valid JSON`.
3. **`buildAuthorSpecPrompt` in `packages/issue-intake/src/profile.ts` should explicitly state the exact OpenSpec files and headings required by the 6 offline Anti-Slop gates** (`.openspec.yaml`, `proposal.md` with `## Target Paths`, `## Acceptance Criteria`, `## Verification Commands`, `design.md`, `tasks.md`, and `specs/<domain>/spec.md` with H3 `### Scenario:` and `WHEN`/`THEN`) so real agents pass `lint_spec` deterministically on `g1`.

## What Changes

1. **Structured prompt contracts in `packages/issue-intake/src/profile.ts`**:
   - In `buildInvestigatePrompt`, explicitly require the final response to include a fenced ```` ```json ```` block containing a single JSON object matching `TriageReport`:
     - `baseSha`: exact string `${baseSha}`
     - `classification`: `"bug" | "feature" | "docs" | "question" | "duplicate"`
     - `confidence`: `"HIGH" | "MEDIUM" | "LOW"`
     - `summary`: concise evidence-grounded summary string
     - `citations`: array of `"path/to/file.ext:line"` strings grounded in the repository at `baseSha`
     - `clarifyingQuestions`: array of at most 3 strings (empty array `[]` when `confidence` is `"HIGH"` and requirements are clear)
   - In `buildAuthorSpecPrompt`, explicitly document the required artifact layout under `openspec/changes/${reservedChangeKey}/`:
     - `.openspec.yaml` (`schema: spec-driven`)
     - `proposal.md` (with `## Root Cause` for `bugfix` or `## Why` / `## Motivation` for `feature`, `## What Changes`, `## Target Paths` listing real repo paths or `path (new)`, `## Acceptance Criteria` using `WHEN`/`THEN`, and `## Verification Commands` with allowlisted commands such as `pnpm build`, `pnpm typecheck`, `pnpm test`)
     - `design.md` (with bounded architecture notes and grounded `file:line` citations)
     - `tasks.md` (checkbox items `- [ ] ...`)
     - `specs/<capability>/spec.md` (H3 `### Scenario: ...` headings with `WHEN` / `THEN` assertions)
2. **Resilient fail-closed JSON extraction in `apps/worker/src/issue-roles.ts` (`parseTriageReportOutput`)**:
   - Preserve fail-closed validation (`validateTriageReport` + exact `expectedBaseSha` match): if no valid `TriageReport` JSON object can be extracted, still throw `Malformed TriageReport output: ...`.
   - Extract candidate JSON payloads in priority order:
     1. Direct trimmed JSON (`JSON.parse(trimmed)`),
     2. Fenced code blocks (` ```json ... ``` ` or ` ``` ... ``` `) scanned from **last to first** (preferring the agent's final response over earlier log/example blocks),
     3. Balanced-brace JSON object substrings scanned from **last to first** in stdout (ignoring strings/escaped quotes properly so CLI banners like `OpenAI Codex v0.172.0 ... codex { ... } tokens used 1234` parse cleanly!).
   - Prefer a candidate that passes `validateTriageReport` (and `expectedBaseSha` when provided); if candidates parse as JSON but fail schema/SHA validation, preserve the specific validation error message (e.g. `baseSha ... does not match ...`, `classification is invalid`, `confidence is invalid`).
3. **Comprehensive tests in `packages/issue-intake/src/triage-templates.test.ts` and `apps/worker/src/issue-roles.test.ts`**:
   - Test `buildInvestigatePrompt` specifies the exact JSON `TriageReport` keys (`baseSha`, `classification`, `confidence`, `summary`, `citations`, `clarifyingQuestions`).
   - Test `buildAuthorSpecPrompt` specifies `.openspec.yaml`, `proposal.md`, `design.md`, `tasks.md`, `### Scenario:`, `## Target Paths`, `## Acceptance Criteria`, and `## Verification Commands`.
   - Test `parseTriageReportOutput` succeeds on:
     - Raw JSON string (existing),
     - Pure fenced ```` ```json ```` block (existing),
     - Realistic `codex exec` stdout with banner header, echoed prompt, fenced JSON block, and `tokens used` footer,
     - Realistic CLI stdout with unfenced balanced JSON object surrounded by prose/banners,
     - Multiple JSON blocks where the last valid `TriageReport` block is selected.
   - Test `parseTriageReportOutput` still fails closed on empty output, prose with no JSON, invalid `classification`/`confidence`, and mismatched `expectedBaseSha`.

## Acceptance Criteria

1. `buildInvestigatePrompt` explicitly instructs the agent to output a fenced JSON `TriageReport` object with exact `baseSha`, `classification`, `confidence`, `summary`, `citations`, and `clarifyingQuestions`.
2. `buildAuthorSpecPrompt` explicitly documents the OpenSpec files and headings required to satisfy the 6 offline Anti-Slop gates.
3. `parseTriageReportOutput` extracts valid `TriageReport` JSON objects from realistic `codex`/`claude`/`opencode` CLI stdout containing banners, tool logs, and footers while remaining strictly fail-closed on malformed JSON, invalid fields, or `baseSha` mismatch.
4. `pnpm build`, `pnpm typecheck`, `pnpm --filter @aidevos-open/issue-intake test`, and `pnpm --filter @aidevos-open/worker test` pass cleanly.

## Target Paths

- `packages/issue-intake/src/profile.ts`
- `packages/issue-intake/src/triage-templates.test.ts`
- `apps/worker/src/issue-roles.ts`
- `apps/worker/src/issue-roles.test.ts`

## Verification Commands

- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/issue-intake test`
- `pnpm --filter @aidevos-open/worker test`
