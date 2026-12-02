# Tasks: 019-oss-security-and-quickstart-guard

- [ ] Author root `SECURITY.md` covering `aidevos-open` threat model, zero-secret sandbox invariants, fail-closed attestation, RLS isolation, and vulnerability disclosure process.
- [ ] Update `docs/quickstart.md` to fix the `compose-demo` selection step, document host port override env vars (`POSTGRES_HOST_PORT`, `GITEA_HOST_PORT`, `CONTROL_PLANE_HOST_PORT`), and document real GitHub + multi-backend (`codex`/`claude-code`/`opencode`/`internal-cli`) gateway setup.
- [ ] Add Vitest regression guard `packages/openspec/src/docs-guard.test.ts` validating both `SECURITY.md` and `docs/quickstart.md` invariants.
- [ ] Run `pnpm --filter @aidevos-open/contracts build` and `pnpm --filter @aidevos-open/openspec test` cleanly.
