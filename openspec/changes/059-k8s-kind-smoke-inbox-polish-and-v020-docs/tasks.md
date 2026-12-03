# Tasks: 059-k8s-kind-smoke-inbox-polish-and-v020-docs

## Implementation Tasks
- [ ] Align `worker.sandboxImage` to `"node:22-alpine"` in both `deploy/k8s/helm/aidevos-open/values.yaml` and `deploy/k8s/helm/aidevos-open/values-kind.yaml`.
- [ ] Create `scripts/verify-k8s-kind-smoke.mjs` supporting `--self-check` (Helm chart + values + `k8s-provider.ts` invariant verification) and live cluster dry-run smoke, and register `verify:k8s-smoke` plus version `"0.2.0"` in `package.json`.
- [ ] Update `apps/web/src/features/reviews/ReviewQueuePage.tsx` so the `codeReviews` header displays `Open Workbench`, `Request Changes (g+1)` (`danger`), and `Approve & Publish` (`primary`) together.
- [ ] Update `README.md`, `CHANGELOG.md`, `docs/architecture.md`, and `packages/openspec/src/docs-guard.test.ts` for `v0.2.0` while preserving all existing Phase D/E guards and zero commercialization terms.

## Verification
- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/openspec test`
- `pnpm --filter @aidevos-open/web test`
- `pnpm verify:k8s-smoke -- --self-check`
