# Tasks for Change 075d

- [ ] 1. Add `selectedGeneration` to `EvidenceResponse` and fence `RunWorkbenchPage.tsx` approvals/rejections/rework/comments to `viewedGeneration === run.generation` with a read-only historical banner and full bilingual i18n.
- [ ] 2. Replace `1zheai/` and `auto/gpt-*` defaults/quick-picks/placeholders with public upstream models across `settings-routes.ts`, `SettingsLayout.tsx`, and locale files, fix nested `engineeringCapacityPolicy` on initial PG insert in `settings-routes.ts`, and guard against private model strings in `packages/openspec/src/docs-guard.test.ts`.
- [ ] 3. Add `getHealth()` + `record.code` handling in `api.ts`, add `loginWithBearerToken()` in `auth.tsx` so `AuthGate` displays invalid-token errors without unmounting, and remove non-dev `dev-operator@local` fallback in `AppShell.tsx`.
- [ ] 4. Fix `ProductsPage.tsx` topology switch race, `PlansPage.tsx` partial-error reporting / 404 state / bilingual i18n, `KeyboardShortcutsModal.tsx` `J/K` label, `SpecsPage.tsx` localized tooltip/placeholder, `SkillGuidePanel.tsx` default port `4100`, delete dead `SettingsModal.tsx`, and update `README.md`, `docs/architecture.md`, `docs/quickstart.md`, `.env.example`, and `requirement-routes.ts`.
- [ ] 5. Verify with `pnpm build`, `pnpm typecheck`, `pnpm --filter @aidevos-open/openspec test`, and `pnpm --filter @aidevos-open/control-plane test`.
