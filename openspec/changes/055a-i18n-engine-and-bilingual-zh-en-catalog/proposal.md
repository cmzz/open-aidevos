# Proposal: 055a-i18n-engine-and-bilingual-zh-en-catalog

## Summary
Introduce a lightweight, strictly typed bilingual internationalization (`zh-CN` / `en-US`) engine and complete developer-grade message catalog in `apps/web` so the entire Console, Settings Hub, Account flows, and Human-AI Collaboration Workbench can render idiomatic Simplified Chinese and English with compile-time key parity and zero raw backend enum leakage.

## Target Paths
- `apps/web/src/lib/locales/en-US.ts`
- `apps/web/src/lib/locales/zh-CN.ts`
- `apps/web/src/lib/i18n.tsx`
- `apps/web/src/lib/i18n.test.ts`

## Design & Requirements
1. **`apps/web/src/lib/locales/en-US.ts`**:
   - Export `enUS` as a flat dot-namespaced `const` dictionary (`nav.*`, `common.*`, `inbox.*`, `issues.*`, `specs.*`, `runs.*`, `workbench.*`, `settings.*`, `auth.*`, `command.*`, `errors.*`).
   - Export `TranslationKey = keyof typeof enUS`.
   - Export `enUSEnums` mapping raw backend enums for domains: `runState`, `intakePhase`, `taskRole`, `forgeKind`, `verdictStatus`, `memberRole`, `authMode`, and `antiSlopGate`.
2. **`apps/web/src/lib/locales/zh-CN.ts`**:
   - Export `zhCN: Record<TranslationKey, string>` and `zhCNEnums` with compile-time parity against `en-US.ts`.
   - Use natural, idiomatic Simplified Chinese engineering terminology (zero stiff machine translation):
     - Primary nav: 待我处理 (Inbox), 需求与议题 (Issues & Topics), 代码库规范 (Specs), 执行大厅 (Runs), 系统设置 (Settings).
     - Settings sections: 通用与语言, 个人访问令牌, 仓库与 Git 平台, 需求源集成, AI 模型与路由, 工作流模板, 并发与容量策略, 成员与权限, 认证与单点登录.
     - Domain terms: 退回修订 (g+1), 待补充信息, 回收超时任务, 交付完整度核查, 已通过验证并签名, 仅限工程并发容量策略, 通过并发布 PR, 跨模型独立审计, 缺陷复现探针, 1→N 需求拆解.
3. **`apps/web/src/lib/i18n.tsx`**:
   - Export `Locale = 'zh-CN' | 'en-US'`, `DEFAULT_LOCALE = 'en-US'`, `LOCALE_STORAGE_KEY = 'aidevos_locale'`, `EnumDomain`.
   - Export `resolveInitialLocale(stored?: string | null, navigatorLanguage?: string | null): Locale` — returns valid stored locale first, else detects `/^zh/i` browser language as `'zh-CN'`, else `'en-US'`.
   - Export `translateMessage(locale: Locale, key: TranslationKey, params?: Record<string, string | number>): string` supporting `{{param}}` interpolation.
   - Export `formatLocalizedEnum(locale: Locale, domain: EnumDomain, value: string | null | undefined): string` with safe fallback to raw value if unknown.
   - Export `I18nProvider` (syncs `document.documentElement.lang` and `localStorage` safely) and `useI18n()` returning `{ locale, setLocale, toggleLocale, t, formatEnum, isZh }`.
4. **`apps/web/src/lib/i18n.test.ts`**:
   - Assert exact key parity between `enUS` and `zhCN`, non-empty values, and identical `{{placeholder}}` token sets per key.
   - Assert `resolveInitialLocale` priority rules, `translateMessage` interpolation, and `formatLocalizedEnum` coverage across all domains in both locales.

## Non-Goals
- Do NOT modify existing React pages, `App.tsx`, `AppShell.tsx`, or `apps/web/package.json`.

## Acceptance Criteria
1. `apps/web/src/lib/locales/zh-CN.ts` is statically typed against `TranslationKey` so any missing or extra key fails TypeScript typechecking.
2. `resolveInitialLocale` resolves stored preference first, then Chinese browser language, then `'en-US'`.
3. `translateMessage` interpolates `{{param}}` cleanly and `formatLocalizedEnum` localizes all enum domains in both `zh-CN` and `en-US` with safe fallback.
4. `I18nProvider` safely updates `document.documentElement.lang` and `localStorage`.
5. `apps/web/src/lib/i18n.test.ts` passes all parity, interpolation, detection, and enum tests.
