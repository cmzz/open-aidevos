# Spec: Compose Quickstart & CI

## Scenario: Fresh clone Compose cold start
- WHEN an engineer runs `docker compose up -d` on a fresh clone
- THEN Postgres is migrated, Gitea is seeded with `first-change`, and `http://127.0.0.1:4100` displays `first-change` ready to dispatch within 10 minutes.
