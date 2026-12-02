# OpenSpec Change: 048b-live-gitea-webhook-e2e-and-phase-e-docs

## Why

After shipping Waves 10–11 (Built-in Strategic Command quality gates `045` Code Anti-Laziness + `046`/`047a` Independent Spec Auditor, live `GET /api/v1/capacity`, and `047b` redesigned 6-domain Fleet Console UI-to-API closure), two release-readiness items are needed before publishing `v0.1.0` to GitHub `origin`:

1. **Automated Gitea Webhook `spec_pr_open -> merge -> auto-impl` E2E Regression Script**: We need a single repeatable CLI command (`pnpm verify:issue-webhook-e2e`) that verifies signed Gitea `X-Gitea-Signature` HMAC `review_merged` webhook delivery on an `issue_intake` in `spec_pr_open`, proves Landing Proof SHA verification succeeds on an untampered merged OpenSpec commit and dispatches the downstream implementation run when `autoImplRequested: true`, and proves fail-closed HTTP `412` rejection when a tampered/mismatched SHA is submitted.
2. **Phase E Release Documentation Sync**: `README.md`, `CHANGELOG.md`, `docs/quickstart.md`, and `packages/openspec/src/docs-guard.test.ts` need to accurately reflect the Built-in Strategic Command quality gates (`Anti-Laziness` deterministic checks + `Independent Spec Auditor` heterogeneous `cross_review`), the 6-domain Fleet Console (`GET /api/v1/capacity`, Spec Auditor review checklist, Issue Authoring/Decompose, Templates Contract Validator), and `pnpm verify:issue-webhook-e2e`, while strictly maintaining Zero Commercialization invariants.

## What Changes

1. **Webhook E2E Regression Script (`scripts/verify-issue-to-spec-webhook-e2e.mjs`)**:
   - Create an ESM Node 22 script runnable both in:
     - **`--self-check` mode** (offline, zero Docker dependency — spins up an ephemeral local Git repository with a valid OpenSpec change + in-process `buildControlPlaneApp` from `@aidevos-open/control-plane` dist with `GiteaAdapter`, registers a project + `issue_intake` in `spec_pr_open` with `autoImplRequested: true`, computes a real `X-Gitea-Signature` HMAC-SHA256 signature over the Gitea `pull_request` `action: "closed", merged: true` payload):
       1. First sends a **tampered / mismatched `merge_commit_sha`** webhook and asserts fail-closed HTTP `412` (zero runs created!).
       2. Then sends the **authentic merged `merge_commit_sha`** webhook signed with `X-Gitea-Signature`, asserts HTTP `200`/`202` with Landing Proof verified (`spec_landing_proof_verified`) and automatic downstream implementation run creation (`runsCreated >= 1`), and prints a crisp `PASS` summary.
     - **Default live mode** (against running `CONTROL_PLANE_HOST_PORT` / `GITEA_HOST_PORT`): verifies Control Plane `/healthz`, `/api/v1/capacity` HTTP 200, and exercises signed Gitea webhook verification against the live Control Plane endpoint (falling back cleanly with clear diagnostics if live webhook secret env is not supplied).
2. **Package Script (`package.json`)**:
   - Add `"verify:issue-webhook-e2e": "node scripts/verify-issue-to-spec-webhook-e2e.mjs"` to `"scripts"`.
3. **Documentation Sync (`README.md`, `CHANGELOG.md`, `docs/quickstart.md`)**:
   - Update `README.md` with concise sections covering:
     - Built-in Strategic Command Quality Gates: deterministic Code Anti-Laziness gates (`MISSING_TARGET_PATH`, `MISSING_TEST_DELTA`) + Independent Spec Auditor (`cross_review` with per-criterion `criteriaVerdicts`, fail-open pitfall auditing, and same-CLI heterogeneous model support).
     - 6-Domain Fleet Console (`Fleet`, `Review Queue`, `Specs`, `Issues` with `Draft Spec PR` & `1 -> N` Epic Decompose, `Templates` Contract Validator, and `Capacity & Locks` backed by `GET /api/v1/capacity`).
     - `pnpm verify:issue-webhook-e2e` verification script.
   - Update `CHANGELOG.md` with Wave 10–12 (`045`–`048`) summary entries.
   - Update `docs/quickstart.md` with `GET /api/v1/capacity`, `cross-model-hardening` Spec Auditor workflow usage, and `pnpm verify:issue-webhook-e2e -- --self-check`.
4. **Documentation Guard Test (`packages/openspec/src/docs-guard.test.ts`)**:
   - Verify `scripts/verify-issue-to-spec-webhook-e2e.mjs` exists, `package.json` declares `verify:issue-webhook-e2e`, and `README.md` + `CHANGELOG.md` document `Anti-Laziness`, `Spec Auditor`, `GET /api/v1/capacity`, and `verify:issue-webhook-e2e` with zero commercialization terms.

## Acceptance Criteria

1. `scripts/verify-issue-to-spec-webhook-e2e.mjs --self-check` executes cleanly (exit code 0) offline, proving both fail-closed `412` rejection on mismatched SHA and verified `review_merged` Landing Proof -> automatic implementation run dispatch with real `X-Gitea-Signature` HMAC-SHA256 signing.
2. `package.json` includes `"verify:issue-webhook-e2e": "node scripts/verify-issue-to-spec-webhook-e2e.mjs"`.
3. `README.md`, `CHANGELOG.md`, and `docs/quickstart.md` accurately document Wave 10–12 capabilities without any forbidden commercialization terms.
4. `packages/openspec/src/docs-guard.test.ts` guards the new script and Phase E documentation invariants.
5. `pnpm build`, `pnpm typecheck`, `pnpm --filter @aidevos-open/openspec test`, and `pnpm verify:issue-webhook-e2e -- --self-check` all pass cleanly.

## Target Paths

- `scripts/verify-issue-to-spec-webhook-e2e.mjs` (new)
- `package.json`
- `README.md`
- `CHANGELOG.md`
- `docs/quickstart.md`
- `packages/openspec/src/docs-guard.test.ts`

## Verification Commands

- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/openspec test`
- `pnpm verify:issue-webhook-e2e -- --self-check`
