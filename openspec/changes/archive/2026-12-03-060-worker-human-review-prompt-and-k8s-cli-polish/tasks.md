# Tasks: 060-worker-human-review-prompt-and-k8s-cli-polish

## Implementation Tasks
- [ ] Update `apps/worker/src/index.ts` to include `summary` and line-anchored `comments` (`filePath:lineNumber: body`) from `previousFailureFeedback` in `g+1` agent and spec-authoring mission prompts.
- [ ] Add unit test in `apps/worker/src/mission-prompt.test.ts` proving `human_review` summary and inline comments render verbatim in `g2` prompts.
- [ ] Fix `commandAvailable` in `scripts/verify-k8s-kind-smoke.mjs` to probe `helm` with `['version', '--short']` and `kubectl` with `['version', '--client']`.
- [ ] Replace literal English labels in `apps/web/src/features/reviews/ReviewQueuePage.tsx` `codeReviews` header with `t('workbench.title')`, `t('workbench.requestChanges')`, and `t('runs.approveAndPublish')`.

## Verification
- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/worker test`
- `pnpm --filter @aidevos-open/web test`
- `pnpm verify:k8s-smoke -- --self-check`
