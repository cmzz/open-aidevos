# Tasks: 030c1 Control-Plane Issue Intake API, Webhook Admission & Dual-Path Handoff

- [ ] Re-export `triage-card`, `profile`, and `templates` from `packages/issue-intake/src/index.ts`
- [ ] Register `issue-triage-to-spec-bug` & `issue-triage-to-spec-feature` templates, add org-scoped intake store/REST endpoints (`GET /issue-intakes`, `POST .../triage`, `POST .../author-spec`), wire `evaluateIssueIntakeAdmission` on issue webhooks, and implement Dual-Path Spec PR merge handoff in `apps/control-plane/src/`
- [ ] Add Fastify integration tests in `apps/control-plane/src/issue-intake.test.ts` and verify using `proposal.md` commands
