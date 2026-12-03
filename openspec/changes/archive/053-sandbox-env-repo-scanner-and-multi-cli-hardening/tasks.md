# Tasks: 053-sandbox-env-repo-scanner-and-multi-cli-hardening

- [ ] Fix `VERIFICATION_COMMAND_PATTERN` in `packages/openspec/src/repo-scanner.ts` to require whitespace or end-of-string (not `\b`) so Docker image tags are never misparsed as commands, and add a regression test in `packages/openspec/src/repo-scanner.test.ts`.
- [ ] Allowlist strictly non-secret runtime control vars in `packages/sandbox/src/index.ts` (`filterSandboxEnv`) while preserving all secret-stripping guards, and add tests in `packages/sandbox/src/index.test.ts`.
- [ ] Harden `opencode`, per-task `codex` `wireApi`, and env-safe `internal-cli` in `packages/coder/src/cli-adapters.ts`, plus `internal-cli` & `wireApi` wiring in `apps/worker/src/index.ts`.
- [ ] Add `claude-code` `stream-json` NDJSON unwrapping to `parseCrossModelReview` in `packages/coder/src/cross-model-review.ts` and add unit tests in `packages/coder/src/index.test.ts`.
- [ ] Run `pnpm build`, `pnpm typecheck`, `pnpm --filter @aidevos-open/openspec test`, `pnpm --filter @aidevos-open/sandbox test`, `pnpm --filter @aidevos-open/coder test`, and `pnpm --filter @aidevos-open/worker test`.
