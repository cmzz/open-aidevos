# Enterprise OIDC, RBAC & CODEOWNERS Specification

## ADDED Requirements

### Requirement: Cryptographic OIDC Identity Verification
Under `AUTH_MODE=oidc`, every API request SHALL present a cryptographically valid, unexpired Bearer JWT matching configured `issuer` and `audience`, with zero fallback to `default` org headers.

#### Scenario: Rejecting expired or wrong-audience JWT
- **WHEN** a request presents an expired JWT or a JWT signed for a different audience
- **THEN** verification throws `OIDC_TOKEN_INVALID` fail-closed.

### Requirement: CODEOWNERS Approval Resolution
The platform SHALL resolve required reviewers from repository `CODEOWNERS` using standard last-matching-rule-wins semantics.

#### Scenario: Matching nested path override in CODEOWNERS
- **WHEN** `CODEOWNERS` assigns `* @platform` and `src/auth/** @security-team` and a candidate modifies `src/auth/oidc.ts`
- **THEN** `resolveRequiredApprovers` returns `@security-team`.
