# Design: Live Fleet Console & 10-Minute Compose E2E

## Static Web Serving & API Contract
- `apps/control-plane` serves `/api/v1/*`, `/healthz`, and built static assets from `apps/web/dist` (SPA fallback for client routes) so single-port `http://127.0.0.1:4100` works out of the box.
- `GET /api/v1/runs/:id/evidence` returns structured unified diff hunks (parsed server-side from the attested candidate diff), `head_sha`, `diff_sha`, verification logs/exit codes, attestation envelope metadata (`keyId`, `alg`, `verified: true`), and PR/MR link once published.

## Automated Compose Bootstrap (`deploy/compose/bootstrap.mjs`)
1. Run `0001_initial.sql` idempotently against PostgreSQL.
2. Wait for Gitea `/api/v1/version`, create demo org/user + access token, create `demo/sample-service` repository, push initial app code + `openspec/changes/first-change/`.
3. Seed `orgs`, `projects`, `quota_policies`, and the 5 YAML templates from `templates/workflows/` into `workflow_templates`.
4. Trigger initial `sync-specs` so `first-change` appears immediately in Screen 1 upon opening `http://127.0.0.1:4100`.
