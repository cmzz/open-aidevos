# Proposal: CLI Operator Commands for Run Status & Live Sandbox Logs

## Context
Engineers adopting `aidevos-open` often prefer monitoring delivery runs and inspecting live sandbox milestones from their terminal via `pnpm cli` rather than switching to the browser. Now that `GET /api/v1/runs/:id/logs` is live, `scripts/aidevos-cli.mjs` should expose `status` and `logs` subcommands.

## Scope & Target Paths
- `scripts/aidevos-cli.mjs`
- `packages/openspec/src/cli-smoke.test.ts`

## Acceptance Criteria
1. Add `status [runId]` subcommand to `scripts/aidevos-cli.mjs`:
   - Without `runId`, fetches `GET /api/v1/runs` and prints a concise JSON summary (`id`, `specChangeKey`, `generation`, `state`, `headSha`).
   - With `runId`, fetches `GET /api/v1/runs/<runId>` and prints the run summary plus each task's `nodeKey`, `kind`, `state`, and `failureCode`.
2. Add `logs <runId>` subcommand to `scripts/aidevos-cli.mjs`:
   - Fetches `GET /api/v1/runs/<runId>/logs` (forwarding optional `AIDEVOS_TOKEN` Bearer auth header) and prints timestamped milestone entries cleanly (or a clear message when empty).
3. Update the usage help text in `scripts/aidevos-cli.mjs` to list `status` and `logs` alongside existing subcommands (`lint`, `sync`, `dispatch`, `watch`, `compile-issue`).
4. Add a clean, readable Vitest test `packages/openspec/src/cli-smoke.test.ts` (using `fileURLToPath(import.meta.url)`) verifying `node scripts/aidevos-cli.mjs --help` prints all subcommands including `status` and `logs` and exits cleanly.

## Verification Commands
- `pnpm --filter @aidevos-open/contracts build`
- `pnpm --filter @aidevos-open/openspec build`
- `pnpm --filter @aidevos-open/openspec test`
