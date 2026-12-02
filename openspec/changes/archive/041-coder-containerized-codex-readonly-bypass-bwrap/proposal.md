# OpenSpec Change: 041-coder-containerized-codex-readonly-bypass-bwrap

## Why

Live end-to-end dogfooding of `role: 'investigate'` on real Gitea Issue #37 (`demo/aidevos-open#37`) inside a hardened Docker container (`CapDrop=ALL`, `SecurityOpt=no-new-privileges`, `uid=10001`, kernel-enforced `/workspace:ro` bind mount) exposed a nested-sandbox failure in `packages/coder/src/cli-adapters.ts`:

- Currently, `buildFreshContextCliPlan` for `backend: 'codex'` only passes `--dangerously-bypass-approvals-and-sandbox` when `input.containerized && !input.readOnly`, falling back to `-s read-only` when `input.containerized && input.readOnly`.
- Inside a `CapDrop=ALL` Docker/Kata container, `codex`'s internal `-s read-only` tries to create an unprivileged user namespace (`bwrap`), which the container kernel blocks before any shell inspection command can execute (causing `investigate` and `cross_review` to fail with no repository inspection).
- Because the outer Docker/Kata container already enforces read-only `/workspace:ro` at the VFS level (`readOnlyWorkspace: true`, verified by Fault-Injection Gate 5), `codex` inside a hardened container (`input.containerized === true`) must pass `--dangerously-bypass-approvals-and-sandbox` for both `readOnly: true` and `readOnly: false`, while non-containerized execution (`input.containerized !== true`) continues to pass `-s read-only` / `-s workspace-write`.

## What Changes

1. **`packages/coder/src/cli-adapters.ts`**:
   - In `buildFreshContextCliPlan` for `backend === 'codex'`, change `if (input.containerized && !input.readOnly)` to `if (input.containerized)` so containerized `codex` always relies on the external hardened Docker/Kata container boundary (`CapDrop=ALL`, `uid=10001`, `/workspace:ro` when `readOnly: true`, `gateway-only`) instead of invoking nested `bwrap` user namespaces.
   - Keep `readOnly: input.readOnly` on the returned `FreshContextCommandPlan`, and keep non-containerized (`!input.containerized`) behavior strictly unchanged (`-s read-only` when `readOnly: true`, `-s workspace-write` when `readOnly: false`).
   - Keep `claude-code`, `opencode`, and `internal-cli` behavior unchanged.
2. **`packages/coder/src/index.test.ts`**:
   - Add/update unit tests verifying:
     - `backend: 'codex'`, `containerized: true`, `readOnly: true` includes `--dangerously-bypass-approvals-and-sandbox`, excludes `-s`, and sets `plan.readOnly === true`.
     - `backend: 'codex'`, `containerized: true`, `readOnly: false` includes `--dangerously-bypass-approvals-and-sandbox` and excludes `-s`.
     - `backend: 'codex'`, `containerized: false` (or omitted), `readOnly: true` includes `-s`, `read-only` and excludes `--dangerously-bypass-approvals-and-sandbox`.
     - `backend: 'codex'`, `containerized: false` (or omitted), `readOnly: false` includes `-s`, `workspace-write` and excludes `--dangerously-bypass-approvals-and-sandbox`.

## Acceptance Criteria

1. `buildFreshContextCliPlan({ backend: 'codex', containerized: true, readOnly: true, ... })` emits `--dangerously-bypass-approvals-and-sandbox` (no `-s read-only`) and preserves `plan.readOnly === true`.
2. Non-containerized `codex` plans continue emitting `-s read-only` (when `readOnly: true`) and `-s workspace-write` (when `readOnly: false`), never `--dangerously-bypass-approvals-and-sandbox`.
3. `pnpm build`, `pnpm typecheck`, `pnpm --filter @aidevos-open/coder test`, and `pnpm --filter @aidevos-open/worker test` pass cleanly.

## Target Paths

- `packages/coder/src/cli-adapters.ts`
- `packages/coder/src/index.test.ts`

## Verification Commands

- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/coder test`
- `pnpm --filter @aidevos-open/worker test`
