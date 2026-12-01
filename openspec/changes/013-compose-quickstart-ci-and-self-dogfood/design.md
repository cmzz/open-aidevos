# Design: Reproducible Compose Quickstart & Self-Dogfood

## Compose Bootstrap Flow
1. `bootstrap` waits for Postgres health, runs `0001`+`0002` migrations, and ensures the `NOBYPASSRLS` application role exists.
2. `bootstrap` waits for Gitea readiness, creates `demo` user + PAT token (shared via internal volume/env), initializes `demo/sample-service` with `first-change` OpenSpec and webhook.
3. `control-plane` starts with pre-built `dist/` and `apps/web/dist`, registers `demo/sample-service`, and exposes `first-change` ready to dispatch on `http://127.0.0.1:4100`.
