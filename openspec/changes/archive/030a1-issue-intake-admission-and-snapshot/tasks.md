# Tasks: 030a1 Admission Guard & Untrusted Snapshot Builder

- [ ] Implement fail-closed maintainer trigger admission in `packages/issue-intake/src/admission.ts`
- [ ] Implement bounded, HTML-comment-stripped, secret-redacted SHA-256 snapshot builder in `packages/issue-intake/src/snapshot.ts`
- [ ] Export both modules from `packages/issue-intake/src/index.ts` and add thorough Vitest unit tests in `packages/issue-intake/src/admission-snapshot.test.ts`
- [ ] Verify cleanly using `proposal.md` commands
