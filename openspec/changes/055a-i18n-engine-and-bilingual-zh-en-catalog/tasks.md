# Tasks: 055a-i18n-engine-and-bilingual-zh-en-catalog

## Implementation Tasks
- [ ] Create `apps/web/src/lib/locales/en-US.ts` exporting `enUS` as a flat dot-namespaced `const` dictionary (`nav.*`, `common.*`, `inbox.*`, `issues.*`, `specs.*`, `runs.*`, `workbench.*`, `settings.*`, `auth.*`, `command.*`, `errors.*`) and `enUSEnums` mapping `runState`, `intakePhase`, `taskRole`, `forgeKind`, `verdictStatus`, `memberRole`, `authMode`, and `antiSlopGate`.
- [ ] Create `apps/web/src/lib/locales/zh-CN.ts` exporting `zhCN: Record<TranslationKey, string>` and `zhCNEnums` with idiomatic Chinese developer copy matching every key and `{{param}}` placeholder in `en-US.ts`.
- [ ] Create `apps/web/src/lib/i18n.tsx` exporting `Locale`, `TranslationKey`, `EnumDomain`, `LOCALE_STORAGE_KEY`, `resolveInitialLocale`, `translateMessage`, `formatLocalizedEnum`, `I18nProvider`, and `useI18n`.
- [ ] Create `apps/web/src/lib/i18n.test.ts` testing key parity, non-empty translations, placeholder parity between `en-US` and `zh-CN`, locale resolution (`localStorage` + `navigator.language`), interpolation, and `formatLocalizedEnum` in both locales.

## Verification
- `pnpm --filter @aidevos-open/web typecheck`
- `pnpm --filter @aidevos-open/web test`
- `pnpm --filter @aidevos-open/web build`
