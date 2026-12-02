# Tasks: 039-worker-issue-role-hydrate-ordering-and-skip

- [ ] Set `skipHydrate: true` on `investigate` and `author_spec` in `packages/issue-intake/src/templates.ts`, `templates/workflows/issue-triage-to-spec-bug.yaml`, and `templates/workflows/issue-triage-to-spec-feature.yaml`.
- [ ] Update `apps/worker/src/index.ts` so `investigate` and `author_spec` default `skipHydrate` to `true` (`task.input.skipHydrate ?? true`) and run `hydrate` before tightening `workdir` permissions when `skipHydrate === false`.
- [ ] Add regression tests in `packages/issue-intake/src/triage-templates.test.ts` and `apps/worker/src/issue-roles.test.ts` covering default skip and `skipHydrate: false` permission ordering.
- [ ] Verify with `pnpm build`, `pnpm typecheck`, `pnpm --filter @aidevos-open/issue-intake test`, and `pnpm --filter @aidevos-open/worker test`.
