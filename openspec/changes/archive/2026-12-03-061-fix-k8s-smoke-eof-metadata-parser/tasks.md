# Tasks: 061-fix-k8s-smoke-eof-metadata-parser

## Implementation Tasks
- [ ] Replace the regex lookahead in `metadataIdentity()` (and Secret block extraction) in `scripts/verify-k8s-kind-smoke.mjs` with an EOF-safe indented-block parser so `ServiceAccount` manifests without a trailing `spec:` block parse cleanly.
- [ ] Add a Vitest test in `packages/sandbox/src/helm-chart.test.ts` asserting `scripts/verify-k8s-kind-smoke.mjs --self-check` exits `0` with `[k8s-smoke] PASS:`.

## Verification
- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/sandbox test`
- `pnpm verify:k8s-smoke -- --self-check`
