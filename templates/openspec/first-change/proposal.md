# Proposal: Add Deterministic Health Metadata Endpoint

## Context
Internal services need a standardized `/healthz/meta` endpoint exposing service version, build SHA, and readiness checks without leaking secrets or environment variables.

## Scope & Target Paths
- `src/routes/health.ts`
- `tests/health.test.ts`

## Acceptance Criteria
1. `GET /healthz/meta` returns HTTP `200` with JSON `{ "status": "ok", "version": string, "uptimeSeconds": number }`.
2. Response must never include `process.env`, secrets, or database connection strings.
3. Unit tests verify both payload shape and secret-redaction invariant.
4. Existing test suite passes with zero skipped assertions.

## Verification Commands
- `pnpm typecheck`
- `pnpm test`
