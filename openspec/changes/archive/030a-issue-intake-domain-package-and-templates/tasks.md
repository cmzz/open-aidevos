# Tasks: 030a `packages/issue-intake` Bounded Context & Tiered SOP Templates

- [ ] Scaffold `packages/issue-intake/package.json` and `packages/issue-intake/tsconfig.json` following existing workspace package conventions
- [ ] Implement `admission.ts`, `snapshot.ts`, `triage-card.ts`, `profile.ts`, and `index.ts` in `packages/issue-intake/src/`
- [ ] Add `templates/workflows/issue-triage-to-spec-bug.yaml` and `templates/workflows/issue-triage-to-spec-feature.yaml` conforming to `SopTemplateDefinitionSchema`
- [ ] Add comprehensive unit tests in `packages/issue-intake/src/index.test.ts` (including YAML template schema validation) and verify using `proposal.md` commands
