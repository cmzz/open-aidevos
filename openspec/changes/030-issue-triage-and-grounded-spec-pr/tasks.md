# Tasks: 030 Maintainer-Triggered Issue Triage, Grounded Draft Spec PR & Dual-Path Handoff

- [ ] Scaffold workspace package `packages/issue-intake` (`admission.ts`, `snapshot.ts`, `triage-card.ts`, `profile.ts`) with unit tests and register in root `package.json` / `tsconfig.base.json`
- [ ] Implement the 6 deterministic Anti-Slop gates in `packages/openspec/src/spec-slop-guard.ts` with unit tests covering parrot specs, phantom paths, tautological criteria, blast radius, and command allowlist rejections
- [ ] Add `templates/workflows/issue-triage-to-spec-bug.yaml` and `templates/workflows/issue-triage-to-spec-feature.yaml`
- [ ] Implement worker `role: 'investigate'`, `role: 'author_spec'`, and offline `role: 'lint_spec'` (`skipHydrate: true`, `--network=none`) in `apps/worker/src/index.ts`, forwarding `issueContext` and `upstreamOutputs` via `/api/v1/worker/claim`
- [ ] Wire `packages/issue-intake`, `post_issue_comment` / `publish_spec_pr` system actions, REST intake endpoints, and Dual-Path Spec PR merge handoff (default `SpecSyncService` freeze + opt-in `aidevos/auto-impl` enqueue) in `apps/control-plane/src/`
- [ ] Upgrade Fleet Console (`apps/web/src/`): Screen 1 "Issue Pipeline" tab, Screen 3 `SPEC`/`IMPL` run badges, and Screen 4 collapsible Investigation Report panel (strictly 4 screens)
- [ ] Add end-to-end tests covering triage -> Draft Spec PR -> merge -> Spec Discovery & `aidevos/auto-impl` dispatch and verify with `pnpm build`, `pnpm typecheck`, and `pnpm test`
