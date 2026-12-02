# Proposal: `packages/issue-intake` Bounded Context & Tiered Bugfix/Feature SOP Templates (Wave 7C-2)

## Why
Before wiring upstream `Issue -> Investigation -> Grounded Draft OpenSpec PR` into Control Plane and Worker (`030c`), `aidevos-open` needs its clean, Forge-agnostic domain bounded context (`packages/issue-intake`) and declarative tiered SOP workflow templates (`issue-triage-to-spec-bug.yaml`, `issue-triage-to-spec-feature.yaml`) with zero direct Forge HTTP calls (`AGENTS.md` Rule #4) and zero secret exposure (`AGENTS.md` Rule #3).

## What Changes
- **New Workspace Package (`packages/issue-intake/`)**:
  - Add `packages/issue-intake/package.json` (`@aidevos-open/issue-intake`, depending on `@aidevos-open/contracts` & `@aidevos-open/openspec`) and `packages/issue-intake/tsconfig.json`.
  - `src/admission.ts`: Evaluate normalized `ForgeEvent` triggers (`aidevos/triage`, `aidevos/spec`, `/aidevos triage`, `/aidevos spec`, `aidevos/auto-impl`), call `adapter.readActorAccess()` (via dependency injection), fail closed on `bot` / `app` / `unknown` / non-write (`read`/`triage`/`none`/`unknown`) actors, reject `issue_opened` by default (never triggering compute unsolicited), and reject duplicate active `spec_authoring` intakes.
  - `src/snapshot.ts`: Build bounded untrusted-input `IssueSnapshot` from `ForgeIssue` + `ForgeIssueComment[]` (caps: max 30 comments, max 64 KiB total UTF-8 bytes), neutralize/strip hidden HTML comments (`<!-- ... -->`) while setting `hiddenCommentsStripped: true`, redact common secret/token patterns (`ghp_`, `glpat-`, `sk-`, `Bearer `), never fetch external URLs, and compute deterministic `snapshotSha` (`sha256`).
  - `src/triage-card.ts`: Render a single idempotent Markdown Triage Card (`triageMarkerKey(issueNumber)` -> `triage-issue-${issueNumber}`) with Classification (`bug` | `feature` | `docs` | `question` | `duplicate`), grounded `file:line` codebase citations at `baseSha`, Confidence (`HIGH` | `MEDIUM` | `LOW`), max 3 clarifying questions, explicit hard-stop guidance on `question`/`duplicate` or confidence `< HIGH`, and operator next-step instructions (`/aidevos spec` or `aidevos/spec` label).
  - `src/profile.ts`: Select `'bugfix'` vs `'feature'` OpenSpec profile from labels/classification, build canonical `reservedChangeKey` (`issue-<N>-<slug>`, `<= 63` chars), and build prompt mission briefs for `investigate` (`:ro` grounding) and `author_spec` (path-locked under `openspec/changes/<reservedChangeKey>/**`).
  - `src/index.ts` & `src/index.test.ts`: Export all domain helpers and add thorough Vitest unit tests covering admission fail-closed security, snapshot bounding/redaction/HTML-comment stripping, Triage Card rendering/truncation, and profile/prompt generation.
- **Tiered SOP Workflow Templates (`templates/workflows/` + `packages/issue-intake/src/templates.ts`)**:
  - Do NOT add external npm dependencies to `packages/issue-intake/package.json` (`@aidevos-open/contracts` and `@aidevos-open/openspec` are already linked in `pnpm-lock.yaml`).
  - Export `ISSUE_TRIAGE_TO_SPEC_BUG_TEMPLATE` and `ISSUE_TRIAGE_TO_SPEC_FEATURE_TEMPLATE` validated against `SopTemplateDefinitionSchema`, and add matching `templates/workflows/issue-triage-to-spec-bug.yaml` and `templates/workflows/issue-triage-to-spec-feature.yaml` (`investigate` `:ro` agent -> `post_triage` system -> `author_spec` agent -> `verify_spec` offline `role: lint_spec`, `skipHydrate: true`, `network: none` script -> `publish_spec_pr` system, with bounded `failure_loop` `verify_spec -> author_spec`).

## Explicit Non-Goals
- Does NOT touch `packages/contracts`, `packages/forge`, `apps/control-plane`, `apps/worker`, or `apps/web` (wired in `030c` / `030d`).

## Target Paths
- `packages/issue-intake/`
- `templates/workflows/issue-triage-to-spec-bug.yaml`
- `templates/workflows/issue-triage-to-spec-feature.yaml`

## Acceptance Criteria
- `@aidevos-open/issue-intake` builds, typechecks, and passes all unit tests cleanly.
- Admission fails closed on bots, apps, unprivileged users, and unsolicited `issue_opened` events; snapshot strictly enforces 30-comment / 64 KiB caps, strips hidden HTML comments, and redacts secrets; Triage Card caps clarifying questions at 3 and includes exact `baseSha` citations.
- Both new SOP YAML templates parse cleanly against `SopTemplateDefinitionSchema` (verified inside `packages/issue-intake/src/index.test.ts`).

## Verification Commands
- `pnpm build`
- `pnpm --filter @aidevos-open/issue-intake typecheck`
- `pnpm --filter @aidevos-open/issue-intake test`
