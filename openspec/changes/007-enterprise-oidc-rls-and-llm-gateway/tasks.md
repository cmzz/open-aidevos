# Tasks

- [x] Implement cryptographic OIDC JWT verifier (`RS256` / `HS256`) and RBAC policy guard in `apps/control-plane/src/auth/oidc.ts`.
- [x] Implement `CODEOWNERS` parser and `resolveRequiredApprovers()` in `packages/openspec/src/codeowners.ts`.
- [x] Add unit tests proving expired/tampered/wrong-audience JWTs fail closed (`401`), role checks enforce RBAC, and CODEOWNERS last-match-wins rules work accurately.
- [x] Verify with `pnpm build && pnpm typecheck && pnpm test`.
