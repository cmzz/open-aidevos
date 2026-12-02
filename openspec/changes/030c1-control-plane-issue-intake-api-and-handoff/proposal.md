# Proposal: Control-Plane Issue Intake API, Webhook Admission & Dual-Path Spec PR Handoff (Wave 7C-3a)

## Why
With `0003_issue_intake.sql` + `PgIssueIntakeRepository` (`029a`), all 4 Forge adapters (`029b1`/`029b2`), `@aidevos-open/issue-intake` (`030a1`/`030a2`), and the 6 Anti-Slop gates (`030b`) merged, Control Plane needs to wire the domain package into webhook ingress, expose RBAC-gated operator REST endpoints, register the tiered spec-authoring SOP templates, and execute the Dual-Path Spec PR merge handoff.

## What Changes
- **Re-exports (`packages/issue-intake/src/index.ts`)**:
  - Re-export `./triage-card.js`, `./profile.js`, and `./templates.js` alongside `./admission.js` and `./snapshot.js` so `@aidevos-open/issue-intake` exposes its complete public API cleanly.
- **Control Plane Issue Intake Store & Templates (`apps/control-plane/src/`)**:
  - Register `issue-triage-to-spec-bug` and `issue-triage-to-spec-feature` workflow templates in built-in template seeding.
  - Add an org-scoped Issue Intake repository abstraction supporting both `PgIssueIntakeRepository` (Postgres mode) and an in-memory map (unit test mode).
  - Add RBAC/OIDC-gated REST endpoints in `apps/control-plane/src/app.ts`:
    - `GET /api/v1/projects/:id/issue-intakes` — lists org-scoped `issue_intakes` for the project.
    - `POST /api/v1/projects/:id/issue-intakes/:issueNumber/triage` — explicitly creates/upserts intake (`phase: 'triage_queued'`) and records audit trail (optionally enqueueing a `spec_authoring` run when requested).
    - `POST /api/v1/projects/:id/issue-intakes/:issueNumber/author-spec` — creates/updates intake (`phase: 'spec_authoring'`, canonical `reservedChangeKey`) and records audit trail.
  - Wire `evaluateIssueIntakeAdmission` into `POST /api/v1/webhooks/:forgeKind` for `issue_opened`, `issue_labeled`, and `issue_comment_created`:
    - Fail closed on bots, apps, unprivileged users, and unsolicited `issue_opened` events (recording an audit event with zero runs created).
    - On admitted `triage` / `author_spec` / `request_auto_impl` triggers, upsert `issue_intakes` (`autoImplRequested: true` for `request_auto_impl`), record audit trail, and return structured admission telemetry.
  - Wire **Dual-Path Merge Handoff** in `review_merged` webhook handling when the merged PR belongs to a `spec_authoring` intake (`issue_intakes` lookup / matching):
    - Default path: run `specSync.syncProjectSpecs()` on the default branch, transition intake phase to `'spec_merged'`, and record audit trail.
    - Opt-in `aidevos/auto-impl` path: when `intake.autoImplRequested === true` and the newly synced frozen spec matches `intake.reservedChangeKey`, idempotently enqueue a downstream `implementation` run (`requestKey = impl:finalization:${intake.id}:${landingSha}`) and transition phase to `'impl_dispatched'`.
- **Integration Tests (`apps/control-plane/src/issue-intake.test.ts`)**:
  - Add Fastify `app.inject()` integration tests verifying:
    1. Unprivileged / bot / unsolicited `issue_opened` webhook fails closed with zero intakes/runs created.
    2. Verified human maintainer `aidevos/triage`, `aidevos/spec`, and `aidevos/auto-impl` webhooks upsert `issue_intakes` cleanly.
    3. `GET /api/v1/projects/:id/issue-intakes`, `POST .../triage`, and `POST .../author-spec` REST endpoints work cleanly with org isolation.
    4. Dual-Path Spec PR merge handoff transitions `spec_merged` (default) and enqueues idempotent `impl:finalization:...` run (`impl_dispatched`) when `autoImplRequested === true`.

## Explicit Non-Goals
- Does NOT modify `apps/web` (owned in parallel by `030d`) or `apps/worker` (delivered in `030c2`).

## Target Paths
- `packages/issue-intake/src/index.ts`
- `apps/control-plane/src/`

## Acceptance Criteria
- `@aidevos-open/issue-intake` exports all 5 domain submodules cleanly.
- Control Plane exposes `GET /api/v1/projects/:id/issue-intakes`, `POST .../triage`, `POST .../author-spec`, enforces fail-closed admission on Issue webhooks, and executes Dual-Path Spec PR merge handoff.
- All tests in `packages/issue-intake` and `apps/control-plane` pass cleanly.

## Verification Commands
- `pnpm build`
- `pnpm --filter @aidevos-open/control-plane typecheck`
- `pnpm --filter @aidevos-open/control-plane test`
