# Tasks: 030a2 Triage Card, Tiered Profile & SOP Workflow Templates

- [ ] Implement idempotent Triage Card renderer & hard-stop check in `packages/issue-intake/src/triage-card.ts`
- [ ] Implement tiered profile selector, canonical `reservedChangeKey`, and `investigate`/`author_spec` mission prompt builders in `packages/issue-intake/src/profile.ts`
- [ ] Implement `SopTemplateDefinitionSchema`-validated template definitions in `packages/issue-intake/src/templates.ts` and matching YAML files in `templates/workflows/issue-triage-to-spec-{bug,feature}.yaml`
- [ ] Add unit tests in `packages/issue-intake/src/triage-templates.test.ts` (without modifying `index.ts`) and verify using `proposal.md` commands
