# OpenSpec Change: 053-sandbox-env-repo-scanner-and-multi-cli-hardening

## Why

Our 3-subagent audit and Wave 15 live dogfooding uncovered three critical runtime/CLI/parser gaps blocking seamless multi-CLI execution (`codex`, `claude-code`, `opencode`, `internal-cli`) and clean OpenSpec parsing:

1. **False verification command extraction on Docker image tags (`packages/openspec/src/repo-scanner.ts:143`)**: `VERIFICATION_COMMAND_PATTERN` uses word boundary `\b` after `node`, causing prose references to Docker tags like "node:22-alpine" to be extracted as shell verification commands and fail with `exit 127`.
2. **Silent environment variable stripping in `filterSandboxEnv()` (`packages/sandbox/src/index.ts`)**: `ALLOWED_SANDBOX_ENV_EXACT` strips strictly non-secret runtime control variables (`AIDEVOS_MISSION_PROMPT`, `AIDEVOS_MODEL`, `AIDEVOS_READ_ONLY`, `AIDEVOS_BASE_SHA`, `AIDEVOS_RESERVED_CHANGE_KEY`, `NPM_CONFIG_REGISTRY`, `NO_COLOR`, `FORCE_COLOR`, `OPENCODE_CONFIG_CONTENT`, `OPENCODE_DISABLE_AUTOUPDATE`), breaking `internal-cli`, containerized `demo` issue roles, private npm registry hydration, and custom-gateway `opencode`.
3. **Multi-CLI adapter & review parser gaps (`packages/coder/src/cli-adapters.ts`, `packages/coder/src/cross-model-review.ts`, `apps/worker/src/index.ts`)**:
   - `opencode` ignores `gatewayUrl` and passes non-portable `--readonly` instead of `OPENCODE_CONFIG_CONTENT` provider config;
   - `codex` `wire_api` is read from a single global env var, preventing mixed `chat` (e.g. `mimo`) and `responses` (e.g. `gpt-5.6-sol`) tasks in the same worker;
   - `internal-cli` interpolates `{model}` and `{gatewayUrl}` directly into `sh -c` instead of relying on env vars, and is excluded from `cross_review`;
   - `claude-code` outputs `--output-format stream-json` NDJSON envelopes that `parseCrossModelReview` does not unwrap.

## What Changes

1. **Fix `VERIFICATION_COMMAND_PATTERN` (`packages/openspec/src/repo-scanner.ts` & `repo-scanner.test.ts`)**:
   - Require whitespace or end-of-string (`(?:\s|$)`) rather than `\b` after command names so tokens containing colons (e.g. Docker tags like "node:22-alpine") are never extracted as shell commands.
   - Add a regression test in `packages/openspec/src/repo-scanner.test.ts`.
2. **Allowlist non-secret runtime vars (`packages/sandbox/src/index.ts` & `index.test.ts`)**:
   - Add strictly non-secret control variables (`AIDEVOS_MISSION_PROMPT`, `AIDEVOS_MODEL`, `AIDEVOS_READ_ONLY`, `AIDEVOS_GATEWAY_URL`, `AIDEVOS_BASE_SHA`, `AIDEVOS_RESERVED_CHANGE_KEY`, `NPM_CONFIG_REGISTRY`, `NO_COLOR`, `FORCE_COLOR`, `OPENCODE_CONFIG_CONTENT`, `OPENCODE_DISABLE_AUTOUPDATE`) to `ALLOWED_SANDBOX_ENV_EXACT`.
   - Keep Zero-Secret Sandbox Invariant strictly enforced (`DATABASE_URL`, `DOCKER_HOST`, Forge write tokens, non-sentinel `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` remain stripped/blocked).
   - Add regression tests in `packages/sandbox/src/index.test.ts`.
3. **Harden Multi-CLI Adapters & Stream-JSON Review Parsing (`packages/coder/src/cli-adapters.ts`, `packages/coder/src/cross-model-review.ts`, `packages/coder/src/index.test.ts`, `apps/worker/src/index.ts`)**:
   - `opencode`: when `gatewayUrl` is provided, inject `OPENCODE_CONFIG_CONTENT` JSON configuring an OpenAI-compatible provider pointing to `gatewayUrl` with sentinel key + `OPENCODE_DISABLE_AUTOUPDATE='1'`; remove `--readonly` CLI flag (rely on `:ro` workspace mount and read-only permission settings in `OPENCODE_CONFIG_CONTENT`).
   - `codex`: add optional `wireApi?: 'responses' | 'chat'` to `CliAdapterInput` / `buildFreshContextCliPlan` (and `task.input.wireApi` in `apps/worker/src/index.ts`), falling back to `process.env.CODEX_WIRE_API`.
   - `internal-cli`: pass `AIDEVOS_MODEL`, `AIDEVOS_GATEWAY_URL`, `AIDEVOS_MISSION_PROMPT`, `AIDEVOS_READ_ONLY` via env vars instead of raw shell string interpolation of `{model}`/`{gatewayUrl}` (replace placeholders safely with `"$AIDEVOS_MODEL"` / `"$AIDEVOS_GATEWAY_URL"`), and allow `internal-cli` in `apps/worker/src/index.ts` `cross_review`.
   - `claude-code` `stream-json` unwrapping: in `packages/coder/src/cross-model-review.ts`, unwrap NDJSON `stream-json` envelopes (extracting `.result` strings and assistant `.message.content` text blocks) before parsing the Spec Auditor JSON verdict so `claude-code` works as an Independent Spec Auditor.
   - Add comprehensive unit tests in `packages/coder/src/index.test.ts`.

## Acceptance Criteria

1. `scanOpenSpecChangesFromDir` never extracts Docker image tags like "node:22-alpine" as verification commands while continuing to extract real node script and pnpm verification commands.
2. `filterSandboxEnv` preserves non-secret `AIDEVOS_*`, `NPM_CONFIG_REGISTRY`, `OPENCODE_CONFIG_CONTENT`, `NO_COLOR`, and `FORCE_COLOR` while continuing to strip all secrets (`DATABASE_URL`, raw API keys, Forge tokens).
3. `buildFreshContextCliPlan` supports per-task `codex` `wireApi`, `opencode` `OPENCODE_CONFIG_CONTENT` gateway routing without `--readonly`, env-safe `internal-cli` (also enabled in worker `cross_review`), and `parseCrossModelReview` unwraps `claude-code` `stream-json` NDJSON envelopes.
4. `pnpm build`, `pnpm typecheck`, `pnpm --filter @aidevos-open/openspec test`, `pnpm --filter @aidevos-open/sandbox test`, `pnpm --filter @aidevos-open/coder test`, and `pnpm --filter @aidevos-open/worker test` all pass cleanly.

## Target Paths

- `packages/openspec/src/repo-scanner.ts`
- `packages/openspec/src/repo-scanner.test.ts`
- `packages/sandbox/src/index.ts`
- `packages/sandbox/src/index.test.ts`
- `packages/coder/src/cli-adapters.ts`
- `packages/coder/src/cross-model-review.ts`
- `packages/coder/src/index.test.ts`
- `apps/worker/src/index.ts`

## Verification Commands

- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/openspec test`
- `pnpm --filter @aidevos-open/sandbox test`
- `pnpm --filter @aidevos-open/coder test`
- `pnpm --filter @aidevos-open/worker test`
