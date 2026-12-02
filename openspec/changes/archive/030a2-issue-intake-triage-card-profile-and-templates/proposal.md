# Proposal: `@aidevos-open/issue-intake` Triage Card, Tiered Profile & SOP Workflow Templates (Wave 7C-2b)

## Why
Alongside fail-closed admission and snapshotting (`030a1`), `packages/issue-intake` needs its single idempotent Triage Card renderer, tiered `bugfix`/`feature` profile & prompt brief builder, and declarative SOP workflow templates so Control Plane and Worker (`030c`) can orchestrate `investigate -> post_triage -> author_spec -> verify_spec -> publish_spec_pr` cleanly with zero thread spam.

## What Changes
- **`packages/issue-intake/src/triage-card.ts`**:
  - Export `triageMarkerKey(issueNumber: string): string` (`triage-issue-${issueNumber}`).
  - Export `renderTriageCard(report: TriageReport): string` rendering a single concise Markdown card with Classification (`bug` | `feature` | `docs` | `question` | `duplicate`), grounded `file:line` codebase citations at `baseSha`, Confidence (`HIGH` | `MEDIUM` | `LOW`), max 3 clarifying questions (truncated cleanly if more provided), hard-stop notice when classification is `question`/`duplicate` or confidence `< HIGH`, and operator next-action instructions (`/aidevos spec` or `aidevos/spec` label).
  - Export `shouldHardStopBeforeAuthoring(report: TriageReport): boolean` returning `true` for `question`, `duplicate`, or confidence !== `'HIGH'`.
- **`packages/issue-intake/src/profile.ts`**:
  - Export `selectIssueProfile(input: { labels?: readonly string[]; classification?: TriageClassification }): 'bugfix' | 'feature'`.
  - Export `reserveIssueChangeKey(issueNumber: string, title: string): string` returning canonical lowercase `issue-<N>-<slug>` (`<= 63` chars, no trailing hyphen).
  - Export `buildInvestigatePrompt(...)` and `buildAuthorSpecPrompt(...)` generating zero-trust mission briefs (explicitly marking `/workspace-input/issue-snapshot.json` as untrusted data, requiring `file:line` citations at `baseSha`, and path-locking `author_spec` strictly to `openspec/changes/${reservedChangeKey}/**`).
- **`packages/issue-intake/src/templates.ts` & `templates/workflows/`**:
  - Do NOT add external npm dependencies (`@aidevos-open/contracts` and `@aidevos-open/openspec` are already linked).
  - Export `ISSUE_TRIAGE_TO_SPEC_BUG_TEMPLATE` and `ISSUE_TRIAGE_TO_SPEC_FEATURE_TEMPLATE` validated against `SopTemplateDefinitionSchema` (`investigate` `:ro` agent -> `post_triage` system -> `author_spec` agent -> `verify_spec` offline `role: lint_spec`, `skipHydrate: true`, `network: none` script -> `publish_spec_pr` system, with bounded `failure_loop` `verify_spec -> author_spec`).
  - Add matching YAML files `templates/workflows/issue-triage-to-spec-bug.yaml` and `templates/workflows/issue-triage-to-spec-feature.yaml`.
- **Unit Tests (`packages/issue-intake/src/triage-templates.test.ts`)**:
  - Add comprehensive Vitest unit tests covering Triage Card rendering/question cap/hard-stop, profile selection, changeKey canonicalization, prompt security markers, and `SopTemplateDefinitionSchema` validation of both templates + YAML file existence.

## Explicit Non-Goals
- Do NOT edit `packages/issue-intake/src/index.ts`, `admission.ts`, or `snapshot.ts` (owned in parallel by `030a1`; `030c` will wire re-exports).

## Target Paths
- `packages/issue-intake/src/triage-card.ts`
- `packages/issue-intake/src/profile.ts`
- `packages/issue-intake/src/templates.ts`
- `packages/issue-intake/src/triage-templates.test.ts`
- `templates/workflows/issue-triage-to-spec-bug.yaml`
- `templates/workflows/issue-triage-to-spec-feature.yaml`

## Acceptance Criteria
- `renderTriageCard`, `shouldHardStopBeforeAuthoring`, `selectIssueProfile`, `reserveIssueChangeKey`, `buildInvestigatePrompt`, `buildAuthorSpecPrompt`, and both SOP template constants pass full unit tests.
- Both YAML files exist under `templates/workflows/` and match the schema-validated template definitions.

## Verification Commands
- `pnpm build`
- `pnpm --filter @aidevos-open/issue-intake typecheck`
- `pnpm --filter @aidevos-open/issue-intake test`
