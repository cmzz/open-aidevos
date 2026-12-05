# Change 075b3d: Support Rendered Helm Output for Hydrate NetworkPolicy in K8s Smoke Self-Check

## Context & Problem Statement
`scripts/verify-k8s-kind-smoke.mjs` runs `helm template` when `helm` is installed (such as in GitHub Actions CI and developer workstations with Helm) and falls back to raw template files only when `helm` is unavailable. In `assertNetworkPolicies`, the `hydratePolicy` assertions added for `v0.3.1` look for raw Go template strings (`kubernetes.io/metadata.name: {{ .Values.networkPolicy.hydrateMirrorNamespace | quote }}`, `{{ toYaml .Values.networkPolicy.hydrateMirrorPodSelector | nindent 14 }}`, and `{{ range .Values.networkPolicy.hydrateMirrorCidrs }}`), which fail whenever `helm template` renders those expressions into concrete YAML (`kubernetes.io/metadata.name: "package-mirrors"` and `app.kubernetes.io/component: package-mirror`).

## Proposed Changes
1. **Rendered + Raw Template Parity (`scripts/verify-k8s-kind-smoke.mjs`)**:
   - In `assertNetworkPolicies`, keep verifying `sandbox-hydrate-mirrors-only`, `kubernetes.io/metadata.name: kube-system`, `port: 53`, non-empty explicit egress, `podSelector:`, and mirror ports `443`, `4873`, `8080` on the rendered or fallback `hydratePolicy` document.
   - Accept either rendered values (`kubernetes.io/metadata.name: "package-mirrors"` / `app.kubernetes.io/component: package-mirror`) OR raw Go template expressions (`kubernetes.io/metadata.name: {{ .Values.networkPolicy.hydrateMirrorNamespace | quote }}` / `{{ toYaml .Values.networkPolicy.hydrateMirrorPodSelector | nindent 14 }}`) on `hydratePolicy`, and verify the raw template parameterization (`hydrateMirrorNamespace`, `hydrateMirrorPodSelector`, `hydrateMirrorCidrs`) against `deploy/k8s/helm/aidevos-open/templates/networkpolicy-sandbox.yaml` so both `helm`-enabled and `helm`-absent environments pass deterministically.
2. **Test Coverage (`packages/sandbox/src/helm-chart.test.ts`)**:
   - Ensure `pnpm --filter @aidevos-open/sandbox test` and `node scripts/verify-k8s-kind-smoke.mjs --self-check` pass cleanly in both rendered (`helm` available) and raw-template environments.

## Target Paths
- `scripts/verify-k8s-kind-smoke.mjs`
- `packages/sandbox/src/helm-chart.test.ts`

## Verification
- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/sandbox test`
- `node scripts/verify-k8s-kind-smoke.mjs --self-check`

## Acceptance Criteria
- [ ] `node scripts/verify-k8s-kind-smoke.mjs --self-check` exits 0 with `[k8s-smoke] PASS:` both when `helm` is installed and when `helm` is unavailable.
- [ ] `pnpm --filter @aidevos-open/sandbox test` passes 100% including `helm-chart.test.ts`.

## Security & Architecture Invariants
- Verifier egress stays completely closed (`egress: []`), agent egress stays gateway-only, and hydrate egress stays restricted to DNS + configured mirror targets only.
