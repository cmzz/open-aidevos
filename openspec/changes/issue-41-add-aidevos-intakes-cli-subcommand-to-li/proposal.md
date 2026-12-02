# Proposal: Expose Project Issue Intakes Through the aidevos CLI

## Root Cause
The CLI command catalog ends at `compile-issue` and provides no `intakes` entry (`scripts/aidevos-cli.mjs:23`, `scripts/aidevos-cli.mjs:29`), while an unrecognized command reaches the terminal error branch (`scripts/aidevos-cli.mjs:150`). The matching project read route is already registered at `apps/control-plane/src/app.ts:1246`, returns an `issueIntakes` collection at `apps/control-plane/src/app.ts:1259`, and maps each row's current `phase` at `packages/db/src/issue-intake-repo.ts:28`. The defect is therefore a missing CLI adapter command and help entry over an existing read model.

## What Changes
- Add an `intakes <projectId>` command to `scripts/aidevos-cli.mjs` and advertise its exact usage in `--help`.
- Reject a missing project identifier before issuing a network request, emitting `Usage: aidevos intakes <projectId>` to stderr and exiting with code `2`.
- Retrieve `GET ${baseUrl}/api/v1/projects/${projectId}/issue-intakes` through the existing `headers()` helper, print the JSON response to stdout, and derive success from `res.ok`.
- Extend the CLI smoke suite to cover the new help entry and missing-argument exit contract.

## Target Paths
- `scripts/aidevos-cli.mjs`
- `packages/openspec/src/cli-smoke.test.ts`

## Acceptance Criteria
- WHEN `aidevos --help` is executed, THEN stdout includes `aidevos intakes <projectId>`.
- WHEN `aidevos intakes` is executed without a project identifier, THEN stderr is exactly `Usage: aidevos intakes <projectId>` and the process exits with code `2`.
- WHEN `aidevos intakes <projectId>` receives an OK response from `GET ${baseUrl}/api/v1/projects/${projectId}/issue-intakes`, THEN the request uses `headers()`, stdout contains the response JSON, and the process exits with code `0`.
- WHEN `aidevos intakes <projectId>` receives a non-OK response, THEN stdout contains the response JSON and the process exits with code `1`.

## Verification Commands
- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/openspec test`
