# OpenSpec Change: 039-worker-issue-role-hydrate-ordering-and-skip

## Why

Live end-to-end dogfooding of a real Gitea Issue (`demo/aidevos-open#37`) through `issue-triage-to-spec-feature` uncovered a real worker bug that unit tests missed (because mocked `sandboxProvider.hydrate` was a no-op):

1. In `apps/worker/src/index.ts`, both `role: 'investigate'` and `role: 'author_spec'` call `makeTreeMode(workdir, false)` (`chmod -R a+rX`) **before** `sandboxProvider.hydrate(...)`. Inside the non-root (`uid=10001`) hydrate container, `pnpm install --frozen-lockfile --ignore-scripts` fails immediately with `EACCES: permission denied` (exit 243).
2. `packages/issue-intake/src/templates.ts` and `templates/workflows/issue-triage-to-spec-{bug,feature}.yaml` only set `skipHydrate: true` on `verify_spec`, omitting it on `investigate` and `author_spec` even though read-only source investigation and Markdown OpenSpec authoring do not require `node_modules` hydration.

## What Changes

1. **Templates (`packages/issue-intake/src/templates.ts`, `templates/workflows/issue-triage-to-spec-bug.yaml`, `templates/workflows/issue-triage-to-spec-feature.yaml`)**:
   - Set `skipHydrate: true` on both `investigate` and `author_spec` nodes (keeping `skipHydrate: true` on `verify_spec`).
2. **Worker (`apps/worker/src/index.ts`)**:
   - For `role === 'investigate'` and `role === 'author_spec'`, resolve `shouldSkipHydrate = task.input.skipHydrate ?? true` (so both newly created and previously persisted v1 templates skip hydrate by default, while `skipHydrate: false` can still explicitly opt in).
   - Whenever `shouldSkipHydrate === false` on `investigate` or `author_spec`, ensure `makeTreeMode(workdir, true)` runs **before** `sandboxProvider.hydrate(...)`, and tighten permissions (`makeTreeMode(workdir, false)`, plus `makeTreeMode(authorSpecDirectory, true)` for `author_spec`) **after** `hydrate(...)` completes and before `sandboxProvider.start(...)`.
   - Keep `skipHydrate` default behavior unchanged for regular `implement` tasks (`task.input.skipHydrate === true` skips, otherwise hydrates with writable `workdir`).
3. **Regression Tests (`packages/issue-intake/src/templates.test.ts` or existing test, and `apps/worker/src/issue-roles.test.ts`)**:
   - Assert `ISSUE_TRIAGE_TO_SPEC_BUG_TEMPLATE` and `ISSUE_TRIAGE_TO_SPEC_FEATURE_TEMPLATE` set `skipHydrate: true` on `investigate`, `author_spec`, and `verify_spec`.
   - Assert `investigate` and `author_spec` skip `sandboxProvider.hydrate` by default when `task.input.skipHydrate` is omitted, and emit `hydrate_skipped`.
   - Assert that when `skipHydrate: false` is explicitly set on `investigate` or `author_spec`, `sandboxProvider.hydrate` is called while `workdir` is writable (mode includes group/other write or owner write prior to tightening) and `workdir` is tightened before sandbox start.

## Acceptance Criteria

1. `ISSUE_TRIAGE_TO_SPEC_BUG_TEMPLATE`, `ISSUE_TRIAGE_TO_SPEC_FEATURE_TEMPLATE`, and both YAML files under `templates/workflows/` set `skipHydrate: true` on `investigate`, `author_spec`, and `verify_spec`.
2. In `apps/worker/src/index.ts`, `investigate` and `author_spec` default to skipping hydrate (`task.input.skipHydrate ?? true`), and when `skipHydrate: false` is explicitly requested, `hydrate` executes before read-only/path-locked `makeTreeMode(workdir, false)`.
3. Regression tests in `packages/issue-intake` and `apps/worker` verify both default skip and explicit `skipHydrate: false` ordering.
4. `pnpm build`, `pnpm typecheck`, `pnpm --filter @aidevos-open/issue-intake test`, and `pnpm --filter @aidevos-open/worker test` pass cleanly.

## Target Paths

- `packages/issue-intake/src/templates.ts`
- `packages/issue-intake/src/triage-templates.test.ts`
- `templates/workflows/issue-triage-to-spec-bug.yaml`
- `templates/workflows/issue-triage-to-spec-feature.yaml`
- `apps/worker/src/index.ts`
- `apps/worker/src/issue-roles.test.ts`

## Verification Commands

- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/issue-intake test`
- `pnpm --filter @aidevos-open/worker test`
