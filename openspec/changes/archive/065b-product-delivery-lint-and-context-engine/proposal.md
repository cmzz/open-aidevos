# Proposal: 065b-product-delivery-lint-and-context-engine

## Summary
Implement the pure, zero-hardcoding Product Delivery domain engine in `apps/control-plane/src/product-delivery-lint.ts` (with unit tests in `apps/control-plane/src/product-delivery-lint.test.ts`), covering lenient Agent/Skill package validation, Markdown section parsing and chapter diffing, prompt-injection-safe Agent review context assembly, image magic-byte validation, and short-TTL (<= 15 min) HMAC-SHA256 context capability tokens.

## Target Paths
- `apps/control-plane/src/product-delivery-lint.ts`
- `apps/control-plane/src/product-delivery-lint.test.ts`

## Design & Requirements
1. **Lenient Package Validation (`validateDeliveryPackage`)**:
   - Hard Errors (block upload): safe relative file path check (reject `..`, leading `/`, backslash, duplicate paths, `manifest.json` collision), total package size <= 20MB (`MAX_DELIVERY_PACKAGE_BYTES = 20 * 1024 * 1024`), missing `entryPrdPath`, missing declared `entryDemoPath`/`aiContextPath`.
   - Auto-Fixes: normalize version label prefix (`1.6` -> `v1.6`) and trim whitespace.
   - Warnings (non-blocking): optional configurable `ProductVersionPolicy` regex `pattern`, `allowedBumps`, and `requiredPrdSections` (zero company hardcoding).
   - Compute deterministic canonical `snapshotSha` (SHA-256 over sorted `{path, sha256}` entries).
2. **Markdown Sections & Chapter Diff (`parseMarkdownSections`, `diffMarkdownSections`)**:
   - Parse `#`–`####` headings into `{ anchor, title, level, line }` and compute `changedSections` between old and new PRD Markdown.
3. **Anti-Injection Review Context (`buildRequirementReviewContext`)**:
   - Format PRD, AI Context, demo paths, accepted comments (`【采纳】` / `【已采纳】`), and open comments into a structured Markdown context document prefixed with an explicit data-boundary anti-prompt-injection notice.
4. **Image Magic Bytes & Capability Tokens**:
   - `detectImageContentType(bytes: Buffer)`: validate PNG/JPEG/WebP/GIF magic bytes (`MAX_DEFECT_ATTACHMENT_BYTES = 8 * 1024 * 1024`).
   - `mintContextCapabilityToken` / `verifyContextCapabilityToken`: HMAC-SHA256 tokens strictly capped at TTL <= 15 minutes (`900` seconds) and bound to `{ orgId, snapshotId, snapshotSha, aud: 'requirement-context', exp }`.

## Acceptance Criteria
1. All helpers are cleanly exported from `apps/control-plane/src/product-delivery-lint.ts` and covered by unit tests in `apps/control-plane/src/product-delivery-lint.test.ts`.
2. Control-plane build, typecheck, and targeted lint engine tests pass cleanly.
