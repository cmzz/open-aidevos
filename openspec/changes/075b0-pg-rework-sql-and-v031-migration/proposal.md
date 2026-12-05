# Change 075b0: Fix PostgreSQL Rework Loop Parameter Typing & Add Migration 0010

## Context & Problem Statement
1. **PostgreSQL `rework_loop` Parameter Typing Bug (`packages/db/src/orchestration-repo.ts:831-839`)**: `SET source_ref = regexp_replace(source_ref, '/g[0-9]+$', '/g' || $3::text), generation = $3` causes PostgreSQL parameter type inference to bind `$3` as `text`, failing every automatic verification/review rework on live PostgreSQL with `ERROR 42804: column "generation" is of type integer but expression is of type text`.
2. **Schema Foundation for `v0.3.1` Hardening (`packages/db/migrations/0010_v031_hardening.sql`, `packages/db/src/schema.test.ts`)**: `v0.3.1` hardening requires:
   - `oidc_pkce_states.browser_binding_hash` for `HttpOnly SameSite=Lax` cookie binding;
   - `delivery_plan_items.spec_run_id`, `published_head_sha`, `published_review_url` for separating spec authoring from implementation runs and persisting durable upstream pins;
   - nullable `delivery_plans.initiated_by_user_id` plus `initiated_by_subject` for OIDC Bearer callers;
   - `daily_token_usage` table with `FORCE ROW LEVEL SECURITY` for multi-replica UTC daily token budget tracking.

## Proposed Changes
1. **Fix PostgreSQL Rework SQL (`packages/db/src/orchestration-repo.ts`)**:
   - Update lines 831-839 so `$3` is explicitly typed as integer (`generation = $3::int` and `source_ref = regexp_replace(source_ref, '/g[0-9]+$', '/g' || ($3::int)::text)`).
2. **Add Migration `0010_v031_hardening.sql` (`packages/db/migrations/0010_v031_hardening.sql`)**:
   - `ALTER TABLE oidc_pkce_states ADD COLUMN IF NOT EXISTS browser_binding_hash text;`
   - `ALTER TABLE delivery_plan_items ADD COLUMN IF NOT EXISTS spec_run_id uuid REFERENCES runs(id) ON DELETE SET NULL, ADD COLUMN IF NOT EXISTS published_head_sha text, ADD COLUMN IF NOT EXISTS published_review_url text;`
   - `ALTER TABLE delivery_plans ALTER COLUMN initiated_by_user_id DROP NOT NULL;`
   - `ALTER TABLE delivery_plans ADD COLUMN IF NOT EXISTS initiated_by_subject text;`
   - `CREATE TABLE IF NOT EXISTS daily_token_usage (org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE, usage_day date NOT NULL, tokens_used bigint NOT NULL DEFAULT 0, updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (org_id, usage_day));`
   - Enable `ALTER TABLE daily_token_usage ENABLE ROW LEVEL SECURITY;`, `ALTER TABLE daily_token_usage FORCE ROW LEVEL SECURITY;`, create `org_isolation_daily_token_usage` policy using `org_id = NULLIF(current_setting('app.org_id', true), '')::uuid`, and include a conditional `DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'aidevos_app') THEN GRANT SELECT, INSERT, UPDATE, DELETE ON daily_token_usage TO aidevos_app; END IF; END $$;` block matching `0009_oidc_pkce_states.sql`.
3. **Update Schema Test (`packages/db/src/schema.test.ts`)**:
   - Update `packages/db/src/schema.test.ts` to assert 33 domain tables across migrations `0001_initial.sql` through `0010_v031_hardening.sql`, including `FORCE ROW LEVEL SECURITY` and `GRANT SELECT, INSERT, UPDATE, DELETE ON daily_token_usage TO aidevos_app` (using `.toContain(...)` or properly escaped regexes for parentheses).

## Target Paths
- `packages/db/migrations/0010_v031_hardening.sql`
- `packages/db/src/orchestration-repo.ts`
- `packages/db/src/schema.test.ts`

## Verification
- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/db test`

## Acceptance Criteria
- [ ] `packages/db/src/orchestration-repo.ts` uses `$3::int` and `($3::int)::text` in the `rework_loop` `UPDATE runs` query so PostgreSQL infers `$3` as integer.
- [ ] `packages/db/migrations/0010_v031_hardening.sql` adds `browser_binding_hash`, `spec_run_id`/`published_head_sha`/`published_review_url`, nullable `initiated_by_user_id` + `initiated_by_subject`, and `daily_token_usage` with `ENABLE` + `FORCE ROW LEVEL SECURITY`.
- [ ] `packages/db/src/schema.test.ts` verifies 33 domain tables and all 10 migrations (`0001`–`0010`).
- [ ] `pnpm build`, `pnpm typecheck`, and `pnpm --filter @aidevos-open/db test` all pass cleanly.

## Security & Architecture Invariants
- Multi-tenant `FORCE ROW LEVEL SECURITY` enforced on `daily_token_usage` with zero billing tables introduced.
