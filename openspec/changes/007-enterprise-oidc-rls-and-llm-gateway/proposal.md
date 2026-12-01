# Proposal: Enterprise OIDC/RBAC Authentication, CODEOWNERS Routing, and Corporate LLM Gateway

## Why
Enterprise security and OSPO teams require verified OIDC identity (no single passphrase or default-org fallbacks), CODEOWNERS-aligned human approval accountability, and strict corporate LLM Gateway enforcement (custom CA certs, private proxies, air-gapped endpoint checks) — all 100% open-source with zero enterprise governance paywall.

## What Changes
- Implement cryptographic OIDC JWT verifier (`RS256` / `HS256` via `node:crypto`, strict `iss`/`aud`/`exp`/`nbf` validation) and group-to-org RBAC mapper (`viewer` / `operator` / `approver` / `org_admin`) in `apps/control-plane/src/auth/oidc.ts`.
- Implement standard GitHub/GitLab `CODEOWNERS` parser and file-to-owner matcher in `packages/openspec/src/codeowners.ts` so `human_gate` approval verifies actual code ownership.
- Wire OIDC identity verification cleanly into `apps/control-plane` (strictly forbidding `default` org fallbacks under `AUTH_MODE=oidc`).

## Blueprint & Benchmark Heritage
- Replaces single-founder passphrase auth from `aidevos` with true enterprise OIDC/RBAC.
- Delivers the core enterprise governance plane that **OpenHands** locks behind paid commercial Enterprise, 100% under Apache-2.0.

## Explicit Non-Goals
- No SaaS self-signup or commercial tenant plans.

## Target Paths
- `apps/control-plane/src/auth/`
- `packages/openspec/src/`
- `packages/llm-gateway/src/`
