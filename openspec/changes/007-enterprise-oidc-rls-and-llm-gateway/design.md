# Design: Enterprise OIDC, RBAC & CODEOWNERS

1. **OIDC JWT Verification**: Decodes JWT header/payload, verifies `RS256` (PEM public key / JWKS) or `HS256` signature with constant-time comparison, enforces exact `iss`, `aud`, `exp > now`, `nbf <= now`, and extracts `{ subject, orgId, roles, groups }`. Rejects missing/expired/wrong-audience tokens with HTTP `401`.
2. **RBAC Enforcement**: `viewer` (read), `operator` (sync/dispatch/retry), `approver` (approve/reject `human_gate`), `org_admin` (projects/templates/quotas).
3. **CODEOWNERS Resolution**: Standard last-matching-rule-wins semantics over changed file paths, returning required owners/groups for Screen 4 approval attribution.
