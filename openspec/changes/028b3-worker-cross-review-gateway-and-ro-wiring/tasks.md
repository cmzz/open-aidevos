# Tasks: 028b3 Worker `cross_review` Gateway Wiring, `:ro` Flag & Configurable Agent Timeout

- [ ] Wire `gatewayUrl`, `gatewayEnv`, `sentinelEnv`, `wireApi`, `containerized: true`, and `readOnlyWorkspace: true` into `cross_review` in `apps/worker/src/index.ts`
- [ ] Export `resolveAgentTimeoutSeconds` (respecting `task.input.timeoutSeconds`, then `AGENT_TIMEOUT_SECONDS` clamped `60..3600`, default `900`) and use it for agent sandbox limits/deadline in `apps/worker/src/index.ts`
- [ ] Add unit tests in `apps/worker/src/index.test.ts` and verify using `proposal.md` commands
