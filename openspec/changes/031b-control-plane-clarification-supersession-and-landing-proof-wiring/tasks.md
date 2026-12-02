# Tasks: 031b Control-Plane Clarification Loop, Superseding Spec PR & Landing Proof Wiring

- [ ] Wire `evaluateClarificationResume` into `issue_comment_created` webhook handling for `awaiting_clarification` intakes in `apps/control-plane/src/app.ts`
- [ ] Wire `evaluateRevisionRequest` + `planSpecPrSupersession` (`closeReview`, `stale` marking, close/merge race fail-closed) into `review_comment_created` / `review_submitted` webhook handling in `apps/control-plane/src/app.ts`
- [ ] Wire `verifySpecLandingProof` fail-closed enforcement into `review_merged` spec finalization in `apps/control-plane/src/app.ts`
- [ ] Add Fastify integration tests in `apps/control-plane/src/issue-refinement.test.ts` and verify using `proposal.md` commands
