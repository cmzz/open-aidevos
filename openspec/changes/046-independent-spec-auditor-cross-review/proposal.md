# OpenSpec Change: 046-independent-spec-auditor-cross-review

## Why

Empirical self-bootstrapping across 43 PRs proved that standard verification (`pnpm build && pnpm typecheck && pnpm test`) cannot catch subtle AI shortcuts on its own — e.g., fail-open regex parsing (`[].every() === true`), empty stub logic, missing edge-case guards, or unimplemented Acceptance Criteria that happen not to break pre-existing tests.

`aidevos-open` already has an initial `cross_review` prototype in `packages/coder/src/cross-model-review.ts` and `templates/workflows/cross-model-hardening.yaml`, but it is not yet a production-grade **Built-in Independent Spec Auditor ("Auto Strategic Command")**:
1. `parseCrossModelReview` uses a single regex and crashes on realistic coding CLI stdout (`codex exec` / `claude` / `opencode` banners, tool traces, and token footers) and ignores per-criterion acceptance verdicts.
2. `evaluateCrossModelGate` hard-requires different CLI backends (`implementerBackend !== reviewerBackend`), blocking real enterprise setups where one CLI (such as `codex`) routes implementer and reviewer to two **different model families** (e.g., `mimo-v2.6-pro` vs `gpt-5.6-sol` or `claude-sonnet`).
3. There is no dedicated mission-prompt & audit-context builder that feeds the full OpenSpec (`proposal.md`, `tasks.md`), `AGENTS.md` engineering guardrails, canonical `git diff`, and verification report into the `:ro` independent auditor sandbox and formats rejected findings cleanly for `g2` incremental rework.

## What Changes

1. **Upgrade `packages/coder/src/cross-model-review.ts` (and `packages/coder/src/cross-model-review.test.ts`)**:
   - Extend `CrossModelReviewReport` with optional structured `criteriaVerdicts?: Array<{ criterion: string; status: 'pass' | 'fail'; evidence?: string }>` and `antiLazinessChecks?: { testsAddedOrUpdated?: boolean; failOpenRisksFound?: boolean; invariantsPreserved?: boolean }`.
   - Upgrade `parseCrossModelReview(rawOutput: string)` to be resilient to realistic coding CLI stdout (`codex exec`, `claude`, `opencode`) while remaining strictly **fail-closed**:
     - Scan direct JSON, reverse-order fenced code blocks (` ```json ... ``` ` / ` ``` ... ``` `), and reverse-order balanced-brace JSON objects (properly ignoring braces inside JSON strings/escapes), preferring the last valid `CrossModelReviewReport` object; throw a clear error if none is valid.
     - Normalize `criteriaVerdicts` entries (`criterion`, `status: 'pass' | 'fail'`, optional `evidence`).
   - Expand `inferModelFamily(backend, modelRoute)` to recognize additional model families (`mimo` / `xiaomi`, `glm` / `zhipu`, `llama` / `meta`, `mistral`, `claude` / `anthropic`, `gpt` / `o1` / `o3` / `openai`, `gemini` / `google`, `deepseek`, `qwen`).
   - Upgrade `evaluateCrossModelGate`:
     - Support optional `requireHeterogeneousModel?: boolean` (and keep `requireDifferentBackend` backward-compatible): when `requireHeterogeneousModel` is true (or `requireDifferentBackend` is true), allow same CLI backend **if and only if** `implementerModelRoute` and `reviewerModelRoute` are both provided and resolve to **different model families** (e.g., `codex` + `1zheai/mimo-v2.6-pro` vs `codex` + `auto/gpt-5.6-sol`), while still rejecting same-backend + same-family self-review (`self_review_forbidden` / `same_model_family_forbidden`)!
     - Fail closed (`passed: false`, `reason: 'acceptance_criteria_failed'`) if **any** entry in `report.criteriaVerdicts` has `status === 'fail'`, even if the model mistakenly wrote `verdict: 'approve'`!
     - Fail closed (`passed: false`, `reason: 'fail_open_risk_detected'`) if `report.antiLazinessChecks?.failOpenRisksFound === true` or `report.antiLazinessChecks?.invariantsPreserved === false`, even if `verdict === 'approve'`!
2. **New standalone auditor module `apps/worker/src/spec-auditor.ts` (and `apps/worker/src/spec-auditor.test.ts`)**:
   - Export `buildSpecAuditorMissionPrompt(input)` that reads bounded `openspec/changes/<specChangeKey>/{proposal.md, tasks.md}`, `AGENTS.md`, `git diff` (truncated safely to bounded budget), changed file list, and offline verification summary, and instructs the read-only `:ro` auditor to audit:
     1. Every Acceptance Criterion (`criteriaVerdicts` with `pass` / `fail` + `file:line` evidence),
     2. Anti-Laziness & Fail-Open pitfalls (empty-array `.every() === true`, swallowed exceptions, 0-test shortcuts, missing target paths),
     3. `AGENTS.md` core guardrails (Zero Commercialization, Fail-Closed Verification, Zero-Secret Sandbox, Forge-Agnostic Core, Lease Fencing, OIDC Auth Posture),
     4. Ending with a single fenced ```` ```json ```` block matching `CrossModelReviewReport` (using placeholder values in the prompt schema so an echoed prompt can never spoof approval!).
   - Export `formatSpecAuditorFeedback(report, gate)` producing concise, actionable rework instructions (`file`, `severity`, failed criteria, and exact reason) ready for injection into `g+1` `previousFailureFeedback`.
   - Export `resolveReviewerModel(taskInput, env)` resolving `taskInput.model || env.REVIEWER_AGENT_MODEL || env.CROSS_REVIEW_MODEL || taskInput.modelRoute` so `cross_review` never hardcodes an unroutable placeholder string.
3. **Update `templates/workflows/cross-model-hardening.yaml`**:
   - Add `pnpm build` first before `pnpm typecheck` and `pnpm test` on `verify`, and allow `cross_review` `maxLoops: 2` with `timeoutSeconds: 600` so the built-in Spec Auditor can automatically drive `g1 -> g2` incremental rework cleanly.

## Acceptance Criteria

1. `parseCrossModelReview` extracts valid `CrossModelReviewReport` (including `criteriaVerdicts` and `antiLazinessChecks`) from realistic `codex exec` / `claude` stdout with banners and footers while failing closed on prose/malformed JSON.
2. `evaluateCrossModelGate` supports same-CLI heterogeneous model families (e.g. `mimo` vs `openai`/`anthropic`) while still blocking same-model-family self-review, and fails closed whenever any `criteriaVerdicts` entry is `'fail'`, `failOpenRisksFound === true`, or `invariantsPreserved === false` (even if `verdict === 'approve'`).
3. `apps/worker/src/spec-auditor.ts` builds a grounded `:ro` auditor prompt containing the OpenSpec, `AGENTS.md`, diff, and anti-laziness/fail-open checklist, formats actionable `g+1` rework feedback, and resolves reviewer model cleanly.
4. `pnpm build`, `pnpm typecheck`, `pnpm --filter @aidevos-open/coder test`, and `pnpm --filter @aidevos-open/worker test` pass cleanly.

## Target Paths

- `packages/coder/src/cross-model-review.ts`
- `packages/coder/src/cross-model-review.test.ts`
- `apps/worker/src/spec-auditor.ts`
- `apps/worker/src/spec-auditor.test.ts`
- `templates/workflows/cross-model-hardening.yaml`

## Verification Commands

- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/coder test`
- `pnpm --filter @aidevos-open/worker test`
