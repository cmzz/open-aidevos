# Tasks: 031a Clarification Gate, Superseding Spec PR Planner & Cryptographic Landing Proof

- [ ] Implement maintainer-gated clarification resume & revision request evaluation in `packages/issue-intake/src/clarification.ts`
- [ ] Implement `g1 -> g2` Spec PR supersession planner & close/merge race detector in `packages/issue-intake/src/supersession.ts`
- [ ] Implement cryptographic Landing Proof verifier (`verifySpecLandingProof`) in `packages/issue-intake/src/landing-proof.ts`
- [ ] Re-export all 3 modules from `packages/issue-intake/src/index.ts`, add comprehensive unit tests in `packages/issue-intake/src/refinement.test.ts`, and verify using `proposal.md` commands
