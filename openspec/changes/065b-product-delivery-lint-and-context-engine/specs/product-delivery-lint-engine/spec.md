# Spec: product-delivery-lint-engine

## ADDED Requirements

### Requirement: Lenient Package Validator & Anti-Injection Context Builder
The Control Plane SHALL validate product requirement packages with hard-error/auto-fix/warning tiers, compute canonical `snapshotSha`, and export prompt-injection-framed review contexts gated by <=15m HMAC capability tokens.

#### Scenario: Path traversal and >20MB packages fail hard while version prefix auto-fixes
- **GIVEN** a package with `versionLabel: "1.6"` and valid `prd.md`
- **WHEN** `validateDeliveryPackage` runs
- **THEN** it auto-fixes `versionLabel` to `"v1.6"` and succeeds with a deterministic `snapshotSha`
- **AND** any path containing `..` or total size > 20MB returns `ok: false`.
