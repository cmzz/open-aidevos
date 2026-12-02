# OpenSpec Change: 044-docs-v010-phase-d-closed-loop-and-changelog

## Why

Since `024` and `033` created the initial `v0.1.0` `README.md`, `CHANGELOG.md`, and `docs/quickstart.md`, `aidevos-open` has autonomously self-bootstrapped the entire Phase D upstream Issue-to-OpenSpec pipeline (`028`–`032`, `034`–`043`, plus the live end-to-end `issue-41` -> Draft Spec PR #43 -> Verified Implementation PR #44 closed loop):

- `CHANGELOG.md` still references the older 12-table PostgreSQL schema and stops at milestone `027`.
- `README.md` and `docs/quickstart.md` do not yet document the 13-table `issue_intakes` schema, the end-to-end `Issue -> Triage Card -> Grounded Draft OpenSpec PR -> 6 Offline Anti-Slop Gates -> Merge -> Verified Code PR` loop, Jira/Linear read-only connectors, or the new `aidevos intakes <projectId>` CLI command.

Refreshing these public OSS launch documents keeps the repository front page and changelog accurate and faithful to what is actually built and verified.

## What Changes

1. **`README.md`**:
   - Keep the concise, credible open-source launch structure, Apache-2.0 badge, existing 4 `docs/assets/*.png` screenshots, and 52.4-second local quickstart.
   - Update the architecture flow and overview to include the upstream Issue-to-OpenSpec pipeline (`Issue (GitHub/GHE/GitLab/Gitea/Jira/Linear) -> Read-only Investigation & Idempotent Triage Card -> Path-locked Draft OpenSpec PR -> 6 Offline Anti-Slop Gates -> Maintainer Merge -> Verified Code PR`) while preserving the direct Repo-Native OpenSpec intake path.
   - Mention the 13-table PostgreSQL schema (`FORCE ROW LEVEL SECURITY`, including `issue_intakes`), the 6 live multi-instance fault-injection gates (`pnpm verify:fault-gates-live`), and zero commercialization (engineering capacity quotas only).
2. **`CHANGELOG.md`**:
   - Update the `v0.1.0` section from 12 tables to the canonical **13-table** PostgreSQL state store (adding `issue_intakes` with `FORCE ROW LEVEL SECURITY` and `runs.run_kind` mutual-exclusion constraints).
   - Document the Phase D additions under `### Added`:
     - Multi-forge Issue/Comment/Actor/Review adapters across GitHub, GHE, GitLab, and Gitea.
     - Upstream Issue-to-OpenSpec lifecycle (`@aidevos-open/issue-intake`, worker `investigate` / `author_spec` / `lint_spec` roles, Control Plane `post_triage` & `publish_spec_pr` system actions, 6 deterministic offline Anti-Slop gates, interactive `/aidevos clarify-ok` & `/aidevos revise` supersession, landing-proof verification, Jira/Linear read-only connectors, and `1 -> N` Epic decomposition).
     - Fleet Console Screen 1 `Issue Pipeline` view, `SPEC`/`IMPL` badges, collapsible `Investigation Report`, and `aidevos intakes <projectId>` CLI command.
   - Extend `### Self-Bootstrapped Milestones` through `028`–`043` and `issue-41` (recording the first live end-to-end Issue -> Draft OpenSpec PR -> Verified Code PR delivery).
3. **`docs/quickstart.md`**:
   - Preserve every string guarded by `packages/openspec/src/docs-guard.test.ts` (`compose-demo`, `POSTGRES_HOST_PORT`, `GITEA_HOST_PORT`, `CONTROL_PLANE_HOST_PORT`, `GitHub or GitLab`, `codex`, `claude-code`, `opencode`, `internal-cli`, `OPENAI_UPSTREAM_URL`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `Backend/Model`).
   - Add a concise section showing how to trigger the upstream Issue-to-OpenSpec workflow (`POST /api/v1/projects/:id/issue-intakes/:issueNumber/author-spec` with `enqueueSpecAuthoring: true`) and inspect intakes via `pnpm cli intakes <projectId>` (or `node scripts/aidevos-cli.mjs intakes <projectId>`).
4. **`packages/openspec/src/docs-guard.test.ts`**:
   - Keep all existing `SECURITY.md` and `docs/quickstart.md` assertions intact, and add a focused guard verifying `README.md` and `CHANGELOG.md` reflect the 13-table schema, `issue_intakes`, Anti-Slop gates, and `aidevos intakes` CLI subcommand while containing zero forbidden commercialization terms (`Stripe`, `WeChat Pay`, `Alipay`, `pricing page`).

## Acceptance Criteria

1. `README.md`, `CHANGELOG.md`, and `docs/quickstart.md` accurately document the 13-table schema, Phase D Issue-to-OpenSpec closed loop, 6 offline Anti-Slop gates, Jira/Linear read-only connectors, and `aidevos intakes <projectId>` CLI command.
2. Zero commercialization language or fabricated claims are introduced.
3. All existing and new assertions in `packages/openspec/src/docs-guard.test.ts` pass.
4. `pnpm build`, `pnpm typecheck`, and `pnpm --filter @aidevos-open/openspec test` pass cleanly.

## Target Paths

- `README.md`
- `CHANGELOG.md`
- `docs/quickstart.md`
- `packages/openspec/src/docs-guard.test.ts`

## Verification Commands

- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/openspec test`
