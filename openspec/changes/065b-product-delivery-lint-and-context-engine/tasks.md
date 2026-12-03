# Tasks: 065b-product-delivery-lint-and-context-engine

## Implementation Tasks
- [ ] Implement `validateDeliveryPackage`, `parseMarkdownSections`, `diffMarkdownSections`, `buildRequirementReviewContext`, `detectImageContentType`, `mintContextCapabilityToken`, and `verifyContextCapabilityToken` in `apps/control-plane/src/product-delivery-lint.ts`.
- [ ] Add comprehensive unit tests covering hard errors, auto-fixes, policy warnings, deterministic `snapshotSha`, section diffing, anti-injection framing, image magic bytes, and <=15m HMAC token verification/expiry in `apps/control-plane/src/product-delivery-lint.test.ts`.

## Verification
- `pnpm --filter @aidevos-open/control-plane... build`
- `pnpm --filter @aidevos-open/control-plane typecheck`
- `pnpm --filter @aidevos-open/control-plane exec vitest run src/product-delivery-lint.test.ts`
