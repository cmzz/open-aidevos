# Tasks: 036 Allow AGENT_TIMEOUT_SECONDS Environment Override Above Template Defaults

- [ ] Update `resolveAgentTimeoutSeconds` in `apps/worker/src/index.ts` so a valid `AGENT_TIMEOUT_SECONDS` raises the floor (`Math.max(clampedTask, clampedEnv)`) while staying clamped to `60..3600`
- [ ] Update unit tests in `apps/worker/src/index.test.ts` covering `task < env`, `task > env`, clamping, and fallback defaults
- [ ] Verify cleanly using `proposal.md` commands
