# Proposal: Allow `AGENT_TIMEOUT_SECONDS` Environment Override Above Template Defaults

## Why
Built-in SOP templates (such as `standard-feature`) specify `timeoutSeconds: 900` on their `implement` node. Currently `resolveAgentTimeoutSeconds(taskTimeoutSeconds, envValue)` prefers `taskTimeoutSeconds` over `AGENT_TIMEOUT_SECONDS`, which prevents operators from raising the sandbox timeout via `AGENT_TIMEOUT_SECONDS=1500` in Compose or Kubernetes deployments for slower upstream LLM providers or large multi-file migrations.

## What Changes
- Update `resolveAgentTimeoutSeconds(taskTimeoutSeconds?: number, envValue?: string): number` in `apps/worker/src/index.ts`:
  - Parse `envValue` (if present and valid finite number, clamped to `60..3600`).
  - Parse `taskTimeoutSeconds` (if present and valid finite number, clamped to `60..3600`).
  - If both are present, return `Math.max(clampedTask, clampedEnv)` so operators can safely raise the timeout floor via `AGENT_TIMEOUT_SECONDS` without ever shortening an explicit longer task timeout.
  - If only one is present, return that clamped value; if neither is valid, return `900`.
- Update unit tests in `apps/worker/src/index.test.ts` to verify all combinations (`task < env` -> `env`, `task > env` -> `task`, clamping `60..3600`, missing/invalid -> `900`).

## Target Paths
- `apps/worker/src/index.ts`
- `apps/worker/src/index.test.ts`

## Acceptance Criteria
- `resolveAgentTimeoutSeconds(900, '1500')` returns `1500`, `resolveAgentTimeoutSeconds(1800, '1500')` returns `1800`, and bounds remain clamped to `60..3600`.
- `pnpm --filter @aidevos-open/worker test` and `typecheck` pass cleanly.

## Verification Commands
- `pnpm build`
- `pnpm --filter @aidevos-open/worker typecheck`
- `pnpm --filter @aidevos-open/worker test`
