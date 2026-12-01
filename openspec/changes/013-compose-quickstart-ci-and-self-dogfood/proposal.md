# Proposal: Reproducible 10-Min Docker Compose Quickstart, CI Pipeline, and First Self-Dogfood PR

## Why
Running `docker compose up` on a fresh clone currently fails because `deploy/compose/bootstrap.mjs` does not migrate Postgres or configure Gitea, no production Dockerfiles exist for `control-plane`/`worker`, `deploy/images/node.Dockerfile` lacks `pnpm` and CLI tooling, there is no `.github/workflows/ci.yml`, and `aidevos-open` has not yet delivered a real merged PR against itself.

## What Changes
- Add multi-stage `deploy/images/control-plane.Dockerfile` and `deploy/images/worker.Dockerfile` (including `git`, built `dist/`, and `apps/web/dist`), and add `pnpm`/CLI build support to `deploy/images/node.Dockerfile`.
- Implement real `deploy/compose/bootstrap.mjs` to run SQL migrations, provision a `NOBYPASSRLS` Postgres role, wait for Gitea health, create demo user + API token + demo repo with `templates/openspec/first-change/`, register the project, and sync specs automatically.
- Add `.github/workflows/ci.yml` enforcing DCO, `pnpm typecheck`, `pnpm test`, `pnpm build`, live Postgres+Docker verification, and `helm template` lint; enable structured JSON logging and `/metrics`.
- Execute the first real self-bootstrapped change against `aidevos-open` itself, merge the verified PR, and update living specs in `openspec/specs/`.

## Blueprint & Benchmark Heritage
- Completes the `< 10 min` Compose exit gate (`005`) and self-bootstrapping mission in `PROJECT.md` §2.0.

## Explicit Non-Goals
- No production Helm/K8s release automation yet (scheduled for `017`).

## Target Paths
- `deploy/images/`
- `deploy/compose/bootstrap.mjs`
- `docker-compose.yml`
- `.github/workflows/`
- `openspec/specs/`

## Acceptance Criteria
- 3 clean cold-start `docker compose up -d` runs deliver a human-approved verified Gitea PR in `< 10 min` on macOS and Linux.
- CI runs cleanly on every PR (`typecheck`, `test`, `build`, `helm template`).
- At least 1 real PR on `aidevos-open` is produced by real sandboxed CLI + offline verifier + human approval and merged with auditable remote SHA/Check.

## Verification Commands
- `pnpm typecheck`
- `pnpm test`
- `pnpm build`
- `docker compose config --quiet`
