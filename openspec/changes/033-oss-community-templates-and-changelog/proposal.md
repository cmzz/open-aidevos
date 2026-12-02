# Proposal: OSS Community Templates & v0.1.0 Changelog

## Why
Before tagging and publishing `v0.1.0` publicly on GitHub, contributors and enterprise evaluators need structured Issue templates (ready for Phase D Issue-to-OpenSpec triage), a PR checklist reinforcing DCO and exact-SHA verification discipline, and a clear `CHANGELOG.md` summarizing the `v0.1.0` release and self-bootstrapped milestones.

## What Changes
- Add `.github/ISSUE_TEMPLATE/bug_report.yml` (GitHub Issue Form) capturing reproduction steps, environment (`Docker Compose` / `Kubernetes` / `Kata`), Forge adapter (`github`/`ghe`/`gitlab`/`gitea`), and expected vs. actual behavior.
- Add `.github/ISSUE_TEMPLATE/openspec_proposal.yml` (GitHub Issue Form) capturing motivation, proposed `Target Paths`, `Acceptance Criteria`, and `Verification Commands` so community proposals flow seamlessly into Repo-Native OpenSpecs.
- Add `.github/PULL_REQUEST_TEMPLATE.md` with a concise contributor checklist (OpenSpec reference, `pnpm build && pnpm typecheck && pnpm test`, DCO `Signed-off-by`, zero-commercialization and zero-secret sandbox guardrails).
- Add `CHANGELOG.md` (Keep a Changelog format) documenting `v0.1.0` core capabilities and the self-bootstrapped capabilities delivered in `019`–`027`.

## Target Paths
- `.github/ISSUE_TEMPLATE/bug_report.yml`
- `.github/ISSUE_TEMPLATE/openspec_proposal.yml`
- `.github/PULL_REQUEST_TEMPLATE.md`
- `CHANGELOG.md`

## Acceptance Criteria
- `.github/ISSUE_TEMPLATE/bug_report.yml` and `.github/ISSUE_TEMPLATE/openspec_proposal.yml` are valid GitHub Issue Form YAML files with `name`, `description`, and `body` fields.
- `.github/PULL_REQUEST_TEMPLATE.md` includes checkboxes for OpenSpec linkage, local verification, DCO sign-off, and security guardrails.
- `CHANGELOG.md` documents `[0.1.0]` with accurate capabilities (zero commercialization language, zero fake benchmarks).
- Existing docs-guard and openspec tests continue to pass without modification.

## Verification Commands
- `pnpm --filter @aidevos-open/contracts build`
- `pnpm --filter @aidevos-open/openspec build`
- `pnpm --filter @aidevos-open/openspec test`
