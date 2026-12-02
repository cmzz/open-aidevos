# Design: Project Issue Intake Listing

All code citations in this document resolve at base SHA `e64ec5ec0c96b08766ff63f782d148a0c802106c`.

## Grounded Baseline
- The entrypoint extracts the command and positional arguments before resolving the API base URL and optional bearer token (`scripts/aidevos-cli.mjs:8`, `scripts/aidevos-cli.mjs:9`, `scripts/aidevos-cli.mjs:10`).
- The shared `headers()` helper conditionally adds authorization and merges request-specific headers (`scripts/aidevos-cli.mjs:12`, `scripts/aidevos-cli.mjs:13`, `scripts/aidevos-cli.mjs:16`).
- The help branch prints the current command catalog and exits successfully (`scripts/aidevos-cli.mjs:19`, `scripts/aidevos-cli.mjs:30`).
- Existing project-oriented commands validate a required identifier with stderr usage text and exit code `2` (`scripts/aidevos-cli.mjs:72`, `scripts/aidevos-cli.mjs:74`, `scripts/aidevos-cli.mjs:75`).
- The `watch` command demonstrates the local read pattern: call `fetch` with `headers()`, print parsed JSON, and exit according to `res.ok` (`scripts/aidevos-cli.mjs:101`, `scripts/aidevos-cli.mjs:102`, `scripts/aidevos-cli.mjs:103`, `scripts/aidevos-cli.mjs:104`).
- The control plane already exposes the project intake collection at the requested URL (`apps/control-plane/src/app.ts:1246`, `apps/control-plane/src/app.ts:1247`) and returns `{ issueIntakes: ... }` (`apps/control-plane/src/app.ts:1258`, `apps/control-plane/src/app.ts:1259`).
- The repository listing maps database rows into `IssueIntakeRow` values (`packages/db/src/issue-intake-repo.ts:156`, `packages/db/src/issue-intake-repo.ts:164`), including `phase` (`packages/db/src/issue-intake-repo.ts:28`).
- The smoke suite already launches the CLI as a child process for help coverage (`packages/openspec/src/cli-smoke.test.ts:10`, `packages/openspec/src/cli-smoke.test.ts:13`).

## Behavior Contract
- Add an `intakes` branch beside the existing network commands and add `aidevos intakes <projectId>` to the usage catalog.
- Validate only the presence of `args[0]`; do not normalize or reinterpret the project identifier before placing it in the existing project route path.
- Use `headers()` without adding an extra content type because this is a JSON read request.
- Serialize `await res.json()` to stdout and exit `0` only when `res.ok`; otherwise retain the JSON output and exit `1`.

## Boundaries
- Change only the CLI entrypoint and its existing smoke test; do not modify the API route, intake repository, database migrations, or command package.
- Preserve the current OIDC posture by leaving the server-side viewer check unchanged (`apps/control-plane/src/app.ts:1249`, `apps/control-plane/src/app.ts:1251`) and by continuing to send credentials only through `headers()` (`scripts/aidevos-cli.mjs:12`).
- Preserve the response shape so the CLI prints the server-provided `issueIntakes` payload without field filtering (`apps/control-plane/src/app.ts:1258`, `apps/control-plane/src/app.ts:1259`).
- Keep the blast radius to two existing files and one CLI subcommand.

## Test Strategy
- Extend the current help assertion in `packages/openspec/src/cli-smoke.test.ts:10` to require the new usage text alongside the existing command assertions (`packages/openspec/src/cli-smoke.test.ts:16`, `packages/openspec/src/cli-smoke.test.ts:22`).
- Add a child-process assertion for `aidevos intakes` that checks exact stderr and exit code `2`, following the existing `execFileAsync` harness (`packages/openspec/src/cli-smoke.test.ts:7`, `packages/openspec/src/cli-smoke.test.ts:13`).
