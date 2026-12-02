# Tasks: 031 Interactive Spec Clarification, Cross-Model Review, Superseding Revisions & Landing Proof

- [ ] Extend `SopNodeSchema` (`expectFailure?: boolean`) and `IssueIntake` revision/clarification contracts in `packages/contracts/src/index.ts`
- [ ] Implement maintainer-gated clarification resume, `/aidevos revise` superseding generation protocol (`g1 -> g2` with close/merge race fail-closed), and Landing Proof verification in `packages/issue-intake/src/`
- [ ] Support optional `role: 'repro'` (`expectFailure: true`, `baseSha` offline execution) and heterogeneous `spec_cross_review` (7th Anti-Slop gate) in `apps/worker/src/`, `packages/db/src/`, and `templates/workflows/`
- [ ] Implement atomic Landing Proof finalization transaction (PR merged + frozen `specs` + `audit_events` + optional `aidevos/auto-impl` enqueue) in `apps/control-plane/src/`
- [ ] Expose Spec PR generation lineage, clarification history, and cross-model spec critique in Fleet Console Screen 1 & Screen 4 (`apps/web/src/`)
- [ ] Add unit & fault-injection tests for clarification caps, `g1 -> g2` close/merge races, tampered squash landing proof rejection, and cross-model spec review loops; verify with `pnpm build`, `pnpm typecheck`, and `pnpm test`
