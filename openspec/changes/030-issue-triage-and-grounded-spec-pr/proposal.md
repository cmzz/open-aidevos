# Proposal: Maintainer-Triggered Issue Triage, Grounded Draft OpenSpec PR, and Dual-Path Merge Handoff

## Why
With kernel prerequisites (`028`) and the 13-table `issue_intakes` schema + multi-Forge adapters (`029`) in place, `aidevos-open` can deliver the core upstream **`Issue -> Investigation -> Grounded OpenSpec Design -> Offline Anti-Slop Verification -> Draft OpenSpec PR -> Spec Finalization`** loop. This closes the gap between raw GitHub/GHE/GitLab/Gitea issues and `aidevos-open`'s existing `Spec -> Impl` factory while guaranteeing zero-secret sandboxes, zero unsolicited bot spam, and zero "AI Spec Slop."

## What Changes
- **New Domain Bounded Context (`packages/issue-intake`)**:
  - Implement maintainer-only trigger authorization (`aidevos/triage`, `aidevos/spec`, `/aidevos triage`, `/aidevos spec` verified via `readActorAccess()` against human write/maintain/admin permissions; `bot`/`app`/unprivileged actors fail closed; `issues.opened` never triggers compute by default).
  - Implement bounded untrusted-input snapshotting (max comments, max bytes, hidden HTML comment neutralization/surfacing, zero external URL/attachment fetching, SHA-256 content addressing).
  - Implement idempotent Triage Card renderer (`<!-- aidevos:marker:triage-issue-<N> -->`) emitting classification (`bug` / `feature` / `docs` / `question` / `duplicate`), `file:line` codebase citations at `base_sha`, confidence (`HIGH` / `MEDIUM` / `LOW`), and max 3 clarifying questions (hard-stopping on `question`/`duplicate` or confidence `< HIGH`).
  - Implement tiered OpenSpec profile selection (`bugfix` compact profile vs `feature` standard profile) and deterministic `reserved_change_key` (`issue-<N>-<slug>`).
- **Tiered SOP Workflow Templates (`templates/workflows/`)**:
  - Add `issue-triage-to-spec-bug.yaml` and `issue-triage-to-spec-feature.yaml` built on the existing 4-node SOP state machine (`investigate` `:ro` agent -> `post_triage` system -> `author_spec` path-locked agent -> `verify_spec` offline `--network=none` script -> `publish_spec_pr` system).
- **Worker Role Execution & 6 Deterministic Anti-Slop Gates (`apps/worker` + `packages/openspec`)**:
  - Implement `role: 'investigate'` (read-only `:ro` checkout at `baseSha` -> structured `TriageReport` stored as `artifacts_evidence(kind='log')` + `tasks.output`), `role: 'author_spec'` (receives `issueContext` + `upstreamOutputs` via `/api/v1/worker/claim`, writes strictly under `openspec/changes/<reserved_change_key>/**`), and worker-side offline `role: 'lint_spec'` (`skipHydrate: true`, `--network=none` verification).
  - Enforce 6 deterministic Anti-Slop & Security gates in `packages/openspec/src/spec-slop-guard.ts`: (1) spec-only diff + `git diff --raw -z` mode guard; (2) `targetPaths` & `file:line` citation existence at `baseSha`; (3) Anti-Parrot n-gram overlap `< 70%` + required root-cause section; (4) non-tautological H3 `### Scenario:` GIVEN/WHEN/THEN criteria; (5) blast-radius cap & active `change_key` dedup; (6) `PROJECT.md` invariant & trusted `verificationCommands` allowlist check.
  - Recompute canonical `(head_sha, diff_sha)` and sign exact-SHA attestation before Draft OpenSpec PR publication.
- **Control Plane Orchestration & Dual-Path Merge Handoff (`apps/control-plane`)**:
  - Wire `packages/issue-intake` into webhook ingress and add Control Plane `system` action execution (`post_issue_comment`, `publish_spec_pr` with `draft: true` and `docs(openspec): ...` PR title).
  - Add REST endpoints (`GET /api/v1/projects/:id/issue-intakes`, `POST /api/v1/projects/:id/issue-intakes/:issueNumber/triage`, `POST /api/v1/projects/:id/issue-intakes/:issueNumber/author-spec`) gated by OIDC/RBAC.
  - **Dual-Path Merge Handoff on `review_merged` for `spec_authoring` PRs**:
    - **Default Path**: Run `SpecSyncService.syncProjectSpecs()` on default branch commit `M`, freezing `specs(source_sha = M, issue_intake_id, authoring_run_id, authoring_generation)` so the finalized spec appears immediately in Fleet Console Screen 1 for manual dispatch, and post a completion comment on Issue `#N`.
    - **Opt-In Auto-Dispatch Path**: If the Issue or merged Spec PR carries a maintainer-applied `aidevos/auto-impl` label (and `capabilities.supportsProtectedLandingProof` holds), atomically enqueue the downstream `implementation` run (`request_key = impl:finalization:<id>`, `base_sha = M`).
- **Fleet Console UI Upgrade (`apps/web`)**:
  - Keep strictly 4 screens: replace Screen 1's static `+ Compile Issue` copy-paste form with an **"Issue Pipeline"** sub-tab (read-only stage telemetry, confidence badge, Forge Issue/Spec PR links, and operator trigger buttons); add `SPEC`/`IMPL` badges on Screen 3 (`Fleet Tower`); add a collapsible **Investigation Report** panel on Screen 4 (`PR Evidence Cockpit`).

## Blueprint & Benchmark Heritage
- Synthesizes **AutoCodeRover** (investigation-first grounding), **AWS Kiro** (`bugfix` vs `feature` tiered spec profiles), **Linear AIG** (low-noise single status card), and **Codex/Claude Strategic Council** guardrails against AI Spec Slop and untrusted issue prompt injection.

## Explicit Non-Goals
- Does NOT implement multi-turn webhook clarification resume, heterogeneous `spec_cross_review`, `g1 -> g2` PR-comment supersession, or optional sandbox `repro` probes yet (delivered in `031`).
- Does NOT implement `WORKFLOW.md` auto-triage on `issues.opened` or Jira/Linear connectors yet (delivered in `032`).

## Target Paths
- `packages/issue-intake/`
- `packages/openspec/src/`
- `apps/control-plane/src/`
- `apps/worker/src/`
- `apps/web/src/`
- `templates/workflows/`
- `package.json`
- `tsconfig.base.json`

## Acceptance Criteria
- Maintainer applying `aidevos/triage` or commenting `/aidevos triage` runs read-only `:ro` investigation inside a zero-secret sandbox and posts/updates a single idempotent Triage Card on the Forge Issue; external/bot triggers are fail-closed denied.
- Maintainer applying `aidevos/spec` or `/aidevos spec` produces a Draft OpenSpec PR strictly confined to `openspec/changes/issue-<N>-<slug>/**`, passing all 6 offline Anti-Slop gates and backed by a verified `(head_sha, diff_sha)` attestation.
- Merging the OpenSpec PR to the default branch triggers `SpecSyncService` at landing commit `M`, freezing the spec in Fleet Console Screen 1 for manual dispatch; when `aidevos/auto-impl` is present, Control Plane also enqueues the downstream `implementation` run idempotently.
- Fleet Console remains 4 screens with live Issue Pipeline observability in Screen 1, `SPEC`/`IMPL` run badges in Screen 3, and Investigation Report rendering in Screen 4.

## Verification Commands
- `pnpm build`
- `pnpm typecheck`
- `pnpm test`
