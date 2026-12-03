# Proposal: 055a-i18n-engine-and-bilingual-zh-en-catalog

## Summary
Introduce a lightweight, strictly typed bilingual internationalization (`zh-CN` / `en-US`) engine and complete developer-grade message catalog in `apps/web` so the entire Console, Settings Hub, Account flows, and Human-AI Collaboration Workbench can render idiomatic Simplified Chinese and English with compile-time key parity and zero raw backend enum leakage.

## Motivation
Currently, `apps/web` has hardcoded English strings and raw SQL/RFC jargon across all views, with no Chinese localization or language switcher. Delivering a typed `I18nProvider` + paired `en-US` and `zh-CN` catalogs first lets subsequent UI waves (`055b`, `056b`, `057b`, `058b`) consume `useI18n()` with strict TypeScript safety.

## Scope & Target Paths
- `apps/web/src/lib/i18n.tsx` — Typed `Locale` (`'zh-CN' | 'en-US'`), `LOCALE_STORAGE_KEY`, `resolveInitialLocale(stored, navigatorLanguage)`, `I18nProvider`, `useI18n()` hook returning `{ locale, setLocale, toggleLocale, t, formatEnum, isZh }`, plus safe `{{param}}` template interpolation and `<html lang>` sync.
- `apps/web/src/lib/locales/en-US.ts` — Canonical English message dictionary covering Navigation (4 primary delivery items + Settings), Common actions, Fleet/Runs, Inbox/Reviews, Issues & Topics, OpenSpecs, Run Workbench, 7 Anti-Slop gates, 9 Settings Hub sections, Account/Auth/PAT/RBAC, and enum maps.
- `apps/web/src/lib/locales/zh-CN.ts` — Idiomatic Simplified Chinese developer copy implementing `Record<TranslationKey, string>` with compile-time key parity. Must avoid stiff machine translation and use natural engineering terminology (`待我处理`, `需求与议题`, `代码库规范`, `执行大厅`, `系统设置`, `退回修订 (g+1)`, `待补充信息`, `回收超时任务`, `并发与容量策略`, `交付完整度核查`, `已通过验证并签名`, `通过并发布 PR`, `跨模型独立审计`, `缺陷复现探针`, `1→N 需求拆解`).
- `apps/web/src/lib/i18n.test.ts` — Vitest test suite verifying exact key parity between `en-US` and `zh-CN`, non-empty strings, identical `{{placeholder}}` sets per key, `resolveInitialLocale` priority rules, `interpolate` / `t` formatting, and `formatEnum` coverage across all supported enum domains in both locales.

## Non-Goals
- Do NOT modify existing React pages, `App.tsx`, `AppShell.tsx`, or CSS in this change (`055b` will wire the provider and refactor the UI).
- Do NOT add heavy third-party i18n runtime dependencies; keep `apps/web/package.json` unchanged.

## Acceptance Criteria
1. `apps/web/src/lib/locales/zh-CN.ts` is statically typed against `keyof typeof enUS` so missing or extra keys fail `pnpm typecheck`.
2. `resolveInitialLocale` prioritizes a valid stored locale (`'zh-CN'` or `'en-US'`), otherwise detects `/^zh/i` from browser language to return `'zh-CN'`, and otherwise falls back to `'en-US'`.
3. `t(key, params?)` performs `{{param}}` interpolation cleanly and `formatEnum(domain, value)` maps raw backend enums (`runState`, `intakePhase`, `taskRole`, `forgeKind`, `verdictStatus`, `memberRole`, `authMode`, `antiSlopGate`) to localized human labels in both `zh-CN` and `en-US` with a safe fallback for unknown values.
4. `I18nProvider` syncs `document.documentElement.lang` and `localStorage` safely (guarded against non-browser / SSR / storage exceptions).
5. `apps/web/src/lib/i18n.test.ts` passes and asserts exact key parity, placeholder parity, locale detection, interpolation, and enum localization.
