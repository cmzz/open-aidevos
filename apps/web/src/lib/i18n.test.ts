import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LOCALE,
  formatLocalizedEnum,
  resolveInitialLocale,
  translateMessage,
  type EnumDomain,
} from './i18n';
import { enUS, enUSEnums, type TranslationKey } from './locales/en-US';
import { zhCN, zhCNEnums } from './locales/zh-CN';

type LocalizedEnumCatalog = Readonly<
  Record<EnumDomain, Readonly<Record<string, string>>>
>;

const enumCatalogs: Record<'en-US' | 'zh-CN', LocalizedEnumCatalog> = {
  'en-US': enUSEnums,
  'zh-CN': zhCNEnums,
};

function placeholderTokens(message: string): string[] {
  return Array.from(message.matchAll(/\{\{([^{}]+)\}\}/g), (match) => match[1] ?? '').sort();
}

describe('bilingual message catalogs', () => {
  it('keeps exact translation key parity with non-empty values', () => {
    expect(Object.keys(zhCN).sort()).toEqual(Object.keys(enUS).sort());

    for (const key of Object.keys(enUS) as TranslationKey[]) {
      expect(enUS[key].trim()).not.toBe('');
      expect(zhCN[key].trim()).not.toBe('');
    }
  });

  it('keeps identical interpolation token sets for every translation key', () => {
    for (const key of Object.keys(enUS) as TranslationKey[]) {
      expect(placeholderTokens(zhCN[key])).toEqual(placeholderTokens(enUS[key]));
    }
  });

  it('uses the mandated Simplified Chinese product terminology', () => {
    expect(zhCN['nav.inbox']).toBe('待我处理');
    expect(zhCN['nav.issues']).toBe('需求与议题');
    expect(zhCN['nav.specs']).toBe('代码库规范');
    expect(zhCN['nav.runs']).toBe('执行大厅');
    expect(zhCN['nav.settings']).toBe('系统设置');

    expect(zhCN['settings.section.general']).toBe('通用与语言');
    expect(zhCN['settings.section.tokens']).toBe('个人访问令牌');
    expect(zhCN['settings.section.repos']).toBe('仓库与 Git 平台');
    expect(zhCN['settings.section.integrations']).toBe('需求源集成');
    expect(zhCN['settings.section.models']).toBe('AI 模型与路由');
    expect(zhCN['settings.section.templates']).toBe('工作流模板');
    expect(zhCN['settings.section.capacity']).toBe('并发与容量策略');
    expect(zhCN['settings.section.members']).toBe('成员与权限');
    expect(zhCN['settings.section.auth']).toBe('认证与单点登录');

    expect(zhCN['issues.action.returnForRevision']).toBe('退回修订 (g+1)');
    expect(zhCN['issues.awaitingClarification']).toBe('待补充信息');
    expect(zhCN['runs.reclaimExpiredTasks']).toBe('回收超时任务');
    expect(zhCN['workbench.deliveryCompleteness']).toBe('交付完整度核查');
    expect(zhCN['workbench.verifiedAndSigned']).toBe('已通过验证并签名');
    expect(zhCN['settings.capacityPolicyOnly']).toBe('仅限工程并发容量策略');
    expect(zhCN['runs.approveAndPublish']).toBe('通过并发布 PR');
    expect(zhCN['workbench.independentCrossModelAudit']).toBe('跨模型独立审计');
    expect(zhCN['workbench.reproductionProbe']).toBe('缺陷复现探针');
    expect(zhCN['issues.decompose']).toBe('1→N 需求拆解');
  });
});

describe('locale resolution and message interpolation', () => {
  it('prioritizes a valid stored locale over browser language', () => {
    expect(resolveInitialLocale('en-US', 'zh-CN')).toBe('en-US');
    expect(resolveInitialLocale('zh-CN', 'en-US')).toBe('zh-CN');
  });

  it('detects Chinese browser languages before falling back to en-US', () => {
    expect(resolveInitialLocale(null, 'zh')).toBe('zh-CN');
    expect(resolveInitialLocale(undefined, 'ZH-Hans-CN')).toBe('zh-CN');
    expect(resolveInitialLocale('invalid', 'zh-CN')).toBe('zh-CN');
    expect(resolveInitialLocale(null, 'fr-FR')).toBe('en-US');
    expect(resolveInitialLocale(undefined, null)).toBe(DEFAULT_LOCALE);
  });

  it('interpolates named parameters without changing unknown placeholders', () => {
    expect(translateMessage('en-US', 'common.itemCount', { count: 3 })).toBe('3 items');
    expect(translateMessage('zh-CN', 'common.itemCount', { count: 3 })).toBe('3 项');
    expect(
      translateMessage('en-US', 'runs.triggerRebase', {
        fromGeneration: 1,
        toGeneration: 2,
      }),
    ).toBe('Trigger rebase (g1 → g2)');
    expect(translateMessage('en-US', 'common.itemCount')).toBe('{{count}} items');
  });
});

describe('localized backend enum formatting', () => {
  const expectedDomains: EnumDomain[] = [
    'runState',
    'intakePhase',
    'taskRole',
    'forgeKind',
    'verdictStatus',
    'memberRole',
    'authMode',
    'antiSlopGate',
  ];

  it('defines every expected domain with exact raw-key parity', () => {
    const sortedExpectedDomains = [...expectedDomains].sort();
    expect(Object.keys(enUSEnums).sort()).toEqual(sortedExpectedDomains);
    expect(Object.keys(zhCNEnums).sort()).toEqual(sortedExpectedDomains);

    for (const domain of expectedDomains) {
      expect(Object.keys(zhCNEnums[domain]).sort()).toEqual(Object.keys(enUSEnums[domain]).sort());
    }
  });

  it('localizes every enum value in both locales', () => {
    for (const locale of ['en-US', 'zh-CN'] as const) {
      for (const domain of expectedDomains) {
        const expectedLabels = enumCatalogs[locale][domain];

        for (const [value, expectedLabel] of Object.entries(expectedLabels)) {
          expect(expectedLabel.trim()).not.toBe('');
          expect(formatLocalizedEnum(locale, domain, value)).toBe(expectedLabel);
        }
      }
    }
  });

  it('preserves unknown raw values and handles absent values safely', () => {
    expect(formatLocalizedEnum('en-US', 'runState', 'future_state')).toBe('future_state');
    expect(formatLocalizedEnum('zh-CN', 'runState', 'future_state')).toBe('future_state');
    expect(formatLocalizedEnum('en-US', 'runState', null)).toBe('');
    expect(formatLocalizedEnum('zh-CN', 'runState', undefined)).toBe('');
  });

  it('localizes required domain terminology without raw enum leakage', () => {
    expect(formatLocalizedEnum('zh-CN', 'taskRole', 'repro')).toBe('缺陷复现探针');
    expect(formatLocalizedEnum('zh-CN', 'taskRole', 'cross_review')).toBe('跨模型独立审计');
    expect(formatLocalizedEnum('zh-CN', 'verdictStatus', 'request_changes')).toBe('退回修订 (g+1)');
    expect(formatLocalizedEnum('zh-CN', 'verdictStatus', 'approve')).toBe('通过并发布 PR');
    expect(formatLocalizedEnum('zh-CN', 'intakePhase', 'awaiting_clarification')).toBe('待补充信息');
    expect(formatLocalizedEnum('zh-CN', 'antiSlopGate', 'spec-cross-review')).toBe('跨模型独立审计');
  });
});
