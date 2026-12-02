# Tasks: 028a2 Issue Intake Forge Webhook Routing & Control-Plane Sync Fence

- [ ] Harden `packages/forge/src/index.ts` with header-based webhook routing (`x-github-event`, `object_kind`, `x-gitea-event`), deterministic `sha256` fallback delivery keys, `'DELETE'` HTTP method, and Gitea `Draft: ` title prefix (without double-prefixing)
- [ ] Harden `apps/control-plane/src/app.ts` and `apps/control-plane/src/orchestrator-store.ts` with durable webhook dedupe via `audit_events`, default-branch `push` sync fence, `(project_id, external_id)` `review_merged` lookup, and role-scoped `verificationCommands` override
- [ ] Add Forge and Control Plane tests covering all hardened behaviors
- [ ] Verify cleanly using the verification commands in `proposal.md`
