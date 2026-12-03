# Proposal: 060-worker-human-review-prompt-and-k8s-cli-polish

## Summary
Close three concrete end-to-end defects caught during Strategic Command live dogfooding of v0.2.0:
1. Render human review `summary` and line-anchored `comments` from `previousFailureFeedback` inside `apps/worker/src/index.ts` so `POST /api/v1/runs/:id/request-changes` actually instructs the `g+1` Coding Agent on every requested change.
2. Fix `commandAvailable()` in `scripts/verify-k8s-kind-smoke.mjs` to use `helm version --short` and `kubectl version --client` instead of `--version` (which exits non-zero on real Helm v4 and kubectl v1.33).
3. Localize the 3 action buttons in `apps/web/src/features/reviews/ReviewQueuePage.tsx` (`codeReviews` header) using existing i18n keys.

## Target Paths
- `apps/worker/src/index.ts`
- `apps/worker/src/mission-prompt.test.ts`
- `scripts/verify-k8s-kind-smoke.mjs`
- `apps/web/src/features/reviews/ReviewQueuePage.tsx`

## Design & Requirements
1. **`apps/worker/src/index.ts`**:
   - Extend `FailureFeedback` / `previousFailureFeedback` item types with optional `summary?: string` and `comments?: Array<{ filePath: string; lineNumber: number; body: string }>`.
   - In both `buildAgentMissionPrompt` and `buildSpecAuthoringMissionPrompt` (or a shared helper `formatFailureFeedbackBlock`), render `fb.summary` (e.g., `  Review Summary: ...`) and every item in `fb.comments` (e.g., `  - <filePath>:<lineNumber>: <body>`) alongside `header`, `cmdLine`, and `logBlock`.
2. **`apps/worker/src/mission-prompt.test.ts`**:
   - Add a test passing a `human_review` entry (`kind: 'human_review'`, `slot: 'human-review-g1'`, `summary`, and `comments: [{ filePath, lineNumber, body }]`) in `previousFailureFeedback` to `buildAgentMissionPrompt` and asserting that the review summary and every `filePath:lineNumber` comment appear verbatim in the generated `g2` mission prompt.
3. **`scripts/verify-k8s-kind-smoke.mjs`**:
   - Update `commandAvailable(command)` so `helm` probes with `['version', '--short']` and `kubectl` probes with `['version', '--client']` (keeping `['--version']` as default fallback), ensuring real Helm v4+ and kubectl v1.33+ are reliably detected and `helm lint --strict` + `helm template` execute when Helm is installed.
4. **`apps/web/src/features/reviews/ReviewQueuePage.tsx`**:
   - Replace literal English labels `Open Workbench`, `Request Changes (g+1)`, and `Approve & Publish` in the `codeReviews` header with `t('workbench.title')`, `t('workbench.requestChanges')`, and `t('runs.approveAndPublish')`.

## Acceptance Criteria
1. Worker `g+1` mission prompts include human review `summary` and line-anchored `filePath:lineNumber: body` comments verbatim from `previousFailureFeedback`, verified by Vitest.
2. `scripts/verify-k8s-kind-smoke.mjs` detects real `helm` via `helm version --short` and `kubectl` via `kubectl version --client`.
3. `ReviewQueuePage.tsx` `codeReviews` action buttons render localized copy in both `zh-CN` and `en-US`.
4. Verification commands pass cleanly.
