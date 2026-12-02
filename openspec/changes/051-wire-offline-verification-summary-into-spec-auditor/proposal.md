# OpenSpec Change: 051-wire-offline-verification-summary-into-spec-auditor

## Why

Live dogfooding of the first heterogeneous `cross-model-hardening` run (`050`, implementer `1zheai/mimo-v2.6-pro`, Independent Spec Auditor `auto/gpt-5.6-sol`) proved that the fail-closed Spec Auditor works exactly as intended — and caught a real platform wiring bug:

- When Control Plane serves `/api/v1/worker/claim` for a `cross_review` task, it currently enriches `implementerBackend` and `implementerModel`, **but does NOT attach the current generation's offline `verify` evidence** (`commands`, `exitCode`, `antiLaziness`, bounded `logs`, `toolchainImage`).
- Consequently, `apps/worker/src/index.ts` calls `buildSpecAuditorMissionPrompt(...)` without `offlineVerificationSummary`, causing the prompt to display `## Offline Verification Summary\nNOT PROVIDED` and forcing any honest fail-closed Spec Auditor to reject the "verification commands pass cleanly" criterion!

## What Changes

1. **Enrich `/api/v1/worker/claim` on `cross_review` (`apps/control-plane/src/app.ts`)**:
   - In the `isCrossReviewClaim` block of `POST /api/v1/worker/claim`, read durable evidence for the run at `claimed.run.generation` (via `publisher.listEvidenceDurable(claimed.run.orgId, claimed.run.id)` filtered to `e.generation === claimed.run.generation && e.kind === 'verification' && e.slot.startsWith('verify-')`).
   - Extract a bounded, sanitized `offlineVerificationSummary` object:
     ```ts
     {
       slot: verifyEvidence.slot,
       generation: verifyEvidence.generation,
       headSha: verifyEvidence.headSha,
       diffSha: verifyEvidence.diffSha,
       exitCode: verifyEvidence.payload?.exitCode,
       commands: verifyEvidence.payload?.commands,
       toolchainImage: verifyEvidence.payload?.toolchainImage,
       antiLaziness: verifyEvidence.payload?.antiLaziness,
       logs: typeof verifyEvidence.payload?.logs === 'string'
         ? verifyEvidence.payload.logs.slice(-4000)
         : undefined,
     }
     ```
   - Attach `offlineVerificationSummary` onto `reviewInput` (so `claimed.task.input.offlineVerificationSummary` is delivered to the worker).
2. **Forward `offlineVerificationSummary` into `buildSpecAuditorMissionPrompt` (`apps/worker/src/index.ts`)**:
   - Add `offlineVerificationSummary?: Record<string, unknown>` to `ClaimedPayload['task']['input']`.
   - Pass `offlineVerificationSummary: task.input.offlineVerificationSummary` into `buildSpecAuditorMissionPrompt({ ... })` in the `cross_review` branch.
3. **Tests (`apps/control-plane/src/batch-override.test.ts` & `apps/worker/src/cross-review-wiring.test.ts`)**:
   - In `apps/control-plane/src/batch-override.test.ts`: test that claiming a `cross_review` task after a `verify` task succeeds enriches `claimed.task.input.offlineVerificationSummary` with `exitCode`, `commands`, `headSha`, `diffSha`, and bounded `logs`.
   - In `apps/worker/src/cross-review-wiring.test.ts`: test that `runWorkerOnce` includes the supplied `offlineVerificationSummary` (commands, `exitCode: 0`, and log tail) inside the `## Offline Verification Summary` section of the Spec Auditor prompt instead of `NOT PROVIDED`.

## Acceptance Criteria

1. `POST /api/v1/worker/claim` enriches `cross_review` tasks with the current generation's `verify` evidence as `task.input.offlineVerificationSummary` (`commands`, `exitCode`, `headSha`, `diffSha`, `antiLaziness`, bounded `logs`).
2. `apps/worker/src/index.ts` passes `task.input.offlineVerificationSummary` to `buildSpecAuditorMissionPrompt`, eliminating `NOT PROVIDED` whenever offline verification has run.
3. Unit tests in `apps/control-plane/src/batch-override.test.ts` and `apps/worker/src/cross-review-wiring.test.ts` verify both claim enrichment and prompt rendering.
4. `pnpm build`, `pnpm typecheck`, `pnpm --filter @aidevos-open/control-plane test`, and `pnpm --filter @aidevos-open/worker test` all pass cleanly.

## Target Paths

- `apps/control-plane/src/app.ts`
- `apps/control-plane/src/batch-override.test.ts`
- `apps/worker/src/index.ts`
- `apps/worker/src/cross-review-wiring.test.ts`

## Verification Commands

- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/control-plane test`
- `pnpm --filter @aidevos-open/worker test`
