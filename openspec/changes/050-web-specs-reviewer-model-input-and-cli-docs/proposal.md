# OpenSpec Change: 050-web-specs-reviewer-model-input-and-cli-docs

## Why

Wave 13 (`049a` and `049b`) added heterogeneous `reviewerModel` dispatch support in Control Plane + `apps/web/src/lib/api.ts`, completed the Operator CLI (`capacity`, `approve`, `reject`, `dispatch` flags), and added all 5 hardened Kubernetes Helm templates. Two small, high-value operator-experience gaps remain:

1. **Web `SpecsPage` does not expose a `Reviewer Model` input**: When an operator selects the `cross-model-hardening` workflow template in `apps/web/src/features/specs/SpecsPage.tsx`, they can override the implementer `backend` and `model`, but cannot specify an independent `reviewerModel` override from the UI (even though `api.dispatchBatch` already accepts `reviewerModel`).
2. **Quickstart lacks Operator CLI full-loop and Helm deployment docs**: `docs/quickstart.md` does not yet document `aidevos capacity`, `aidevos approve <runId> --publish`, `aidevos reject <runId> <reason>`, `aidevos dispatch --template cross-model-hardening --reviewer-model ...`, or rendering the hardened Kubernetes Helm chart (`deploy/k8s/helm/aidevos-open`).

## What Changes

1. **Pure Batch Dispatch Payload Builder (`apps/web/src/features/specs/dispatch-payload.ts`)**:
   - Export `buildBatchDispatchPayload(input: { projectId: string; specIds: string[]; templateSlug: string; backendOverride: string; modelOverride: string; reviewerModelOverride: string })` and `supportsReviewerModelOverride(templateSlug: string): boolean` (returns `true` for `'cross-model-hardening'`).
   - Trims optional string overrides, omits blank fields, and only includes `reviewerModel` when `supportsReviewerModelOverride(templateSlug)` is `true` and the trimmed value is non-empty.
2. **Expose `Reviewer Model` Input in `apps/web/src/features/specs/SpecsPage.tsx`**:
   - Add `reviewerModelOverride` state initialized to `''`.
   - When `supportsReviewerModelOverride(selectedTemplate)` is `true`, render an `<Input>` with `aria-label="Reviewer Model Override"` and `placeholder="Reviewer model (e.g. auto/gpt-5.6-sol)"` right beside `modelOverride`.
   - Use `buildBatchDispatchPayload(...)` inside `handleDispatch()` when invoking `api.dispatchBatch(...)`.
3. **Unit Tests (`apps/web/src/ui-gap-closure.test.ts`)**:
   - Add unit tests for `supportsReviewerModelOverride` and `buildBatchDispatchPayload` verifying:
     - `cross-model-hardening` includes trimmed `reviewerModel` when provided and omits it when blank;
     - non-cross-review templates (e.g. `standard-feature`) strip `reviewerModel` even if previously entered;
     - blank `backendOverride`/`modelOverride` normalize to `undefined`.
4. **Operator CLI & Helm Quickstart Sync (`docs/quickstart.md`)**:
   - Add a concise section documenting the full operator CLI commands (`aidevos capacity`, `aidevos dispatch ... --template cross-model-hardening --backend codex --model ... --reviewer-model ...`, `aidevos approve <runId> --publish`, `aidevos reject <runId> <reason>`) and Kubernetes Helm chart validation (`helm template aidevos-open deploy/k8s/helm/aidevos-open`).

## Acceptance Criteria

1. `apps/web/src/features/specs/SpecsPage.tsx` displays a `Reviewer Model Override` input when `cross-model-hardening` is selected and forwards trimmed `reviewerModel` through `buildBatchDispatchPayload` to `api.dispatchBatch`.
2. `buildBatchDispatchPayload` omits `reviewerModel` for non-cross-review templates and normalizes whitespace-only overrides to `undefined`.
3. `docs/quickstart.md` documents the full operator CLI loop (`capacity`, `dispatch` flags, `approve`, `reject`) and Helm template rendering with zero commercialization terms.
4. `pnpm build`, `pnpm typecheck`, `pnpm --filter @aidevos-open/web test`, and `pnpm --filter @aidevos-open/openspec test` all pass cleanly.

## Target Paths

- `apps/web/src/features/specs/dispatch-payload.ts` (new)
- `apps/web/src/features/specs/SpecsPage.tsx`
- `apps/web/src/ui-gap-closure.test.ts`
- `docs/quickstart.md`

## Verification Commands

- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/web test`
- `pnpm --filter @aidevos-open/openspec test`
