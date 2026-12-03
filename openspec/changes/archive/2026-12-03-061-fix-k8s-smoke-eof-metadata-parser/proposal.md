# Proposal: 061-fix-k8s-smoke-eof-metadata-parser

## Summary
Fix `metadataIdentity()` in `scripts/verify-k8s-kind-smoke.mjs` so Kubernetes manifests that end immediately after `metadata:` (such as `ServiceAccount` in `helm template` output) parse `metadata.name` cleanly instead of requiring a subsequent top-level key, and add a unit test in `packages/sandbox/src/helm-chart.test.ts` verifying `verify-k8s-kind-smoke.mjs --self-check` passes cleanly on both Helm-installed and Helm-absent hosts.

## Target Paths
- `scripts/verify-k8s-kind-smoke.mjs`
- `packages/sandbox/src/helm-chart.test.ts`

## Design & Requirements
1. **`scripts/verify-k8s-kind-smoke.mjs`**:
   - Replace the regex lookahead in `metadataIdentity(document)` (which failed on `ServiceAccount` manifests with no key after `metadata:`) with a clean line-by-line parser (just like `readWorkerValue`) that collects indented lines following `^metadata:\s*$` until the next non-indented non-comment line OR end-of-document, and extracts `name` and optional `namespace` cleanly.
   - Apply the same safe EOF-aware block reader in `assertNoRawSecretLiterals(documents)` for `data:` / `stringData:` blocks.
   - Verify `helm lint --strict` and `helm template` rendered output (including `ServiceAccount`, `Role`, `RoleBinding`, `Deployment`, `Service`, `NetworkPolicy`) pass cleanly with real Helm installed.
2. **`packages/sandbox/src/helm-chart.test.ts`**:
   - Add a test invoking `node scripts/verify-k8s-kind-smoke.mjs --self-check` (via `execFileSync`) and asserting exit code `0` and `[k8s-smoke] PASS:` output, plus testing a `ServiceAccount` manifest without a trailing `spec:` block.

## Acceptance Criteria
1. `pnpm verify:k8s-smoke -- --self-check` passes with exit code `0` both when `helm` is installed (including `ServiceAccount` manifests from `helm template`) and when `helm` is absent.
2. Verification commands pass cleanly.
