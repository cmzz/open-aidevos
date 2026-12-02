# Tasks: 038a-spec-authoring-lifecycle-engine

- [ ] Add optional `draft?: boolean` to `TrustedEvidenceAndPublisher.publishIdempotently` in `apps/control-plane/src/publisher-service.ts` and pass `draft: input.draft` to `adapter.upsertReview`.
- [ ] Implement `apps/control-plane/src/spec-authoring-lifecycle.ts` exporting `captureSanitizedIssueSnapshot`, `enrichSpecAuthoringClaimContext`, and `executeSpecAuthoringSystemTask` (`post_triage` and `publish_spec_pr` with fail-closed checks).
- [ ] Add `apps/control-plane/src/spec-authoring-lifecycle.test.ts` covering `draft: true` publishing, snapshot capture, claim context enrichment, authorized/hard-stop/triage-only `post_triage`, and happy-path + fail-closed `publish_spec_pr`.
- [ ] Run `pnpm build`, `pnpm typecheck`, and `pnpm --filter @aidevos-open/control-plane test`.
