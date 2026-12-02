# Proposal: Worker `cross_review` Gateway Wiring, `:ro` Flag & Configurable Agent Timeout (Wave 7A-2c)

## Why
Before upstream `Issue -> Investigation -> OpenSpec` and heterogeneous `spec_cross_review` workflows execute (`030`–`031`), two worker runtime issues in `apps/worker/src/index.ts` need to be resolved:
1. The `cross_review` execution path omits `gatewayUrl`, `gatewayEnv`, `sentinelEnv`, `wireApi`, `containerized: true`, and explicit `readOnlyWorkspace: true` when starting its read-only review sandbox, preventing corporate LLM Gateway routing inside Docker.
2. Default agent timeout is hardcoded to `900` seconds with no environment override (`AGENT_TIMEOUT_SECONDS`) for larger multi-file migrations.

## What Changes
- **Worker `cross_review` Gateway & `:ro` Wiring (`apps/worker/src/index.ts`)**:
  - Extract or share gateway + sentinel env construction so `cross_review` forwards `gatewayUrl`, `gatewayEnv`, `sentinelEnv`, `wireApi`, and `containerized: true` to `buildFreshContextCliPlan` identically to primary agent execution, and passes `readOnlyWorkspace: true` to `sandboxProvider.start`.
- **Configurable Agent Timeout (`apps/worker/src/index.ts`)**:
  - Export `resolveAgentTimeoutSeconds(taskTimeoutSeconds?: number, envValue?: string): number` reading `taskTimeoutSeconds`, else `AGENT_TIMEOUT_SECONDS` (clamped safely to `60..3600`), else `900`, and wire it into `implement` agent `limits.timeoutSeconds` and `deadline`.
- **Unit Tests (`apps/worker/src/index.test.ts`)**:
  - Add unit tests verifying `cross_review` gateway/sentinel/wireApi/containerized/`readOnlyWorkspace` helper wiring and `resolveAgentTimeoutSeconds` clamping & precedence.

## Target Paths
- `apps/worker/src/`

## Acceptance Criteria
- Worker `cross_review` propagates `gatewayUrl`, `gatewayEnv`, `sentinelEnv`, `wireApi`, `containerized: true`, and `readOnlyWorkspace: true`.
- `resolveAgentTimeoutSeconds` respects `task.input.timeoutSeconds`, then `AGENT_TIMEOUT_SECONDS` (clamped `60..3600`), defaulting to `900`.
- All tests in `apps/worker` pass cleanly.

## Verification Commands
- `pnpm build`
- `pnpm --filter @aidevos-open/worker typecheck`
- `pnpm --filter @aidevos-open/worker test`
