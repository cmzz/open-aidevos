import { describe, expect, it } from 'vitest';
import {
  getBreadcrumbPrefix,
  getBreadcrumbKey,
  PRIMARY_NAV_ITEMS,
  SETTINGS_NAV_GROUPS,
  isSettingsRoute,
} from './components/shell/AppShell';
import type { TranslationKey } from './lib/i18n';
import { enUS } from './lib/locales/en-US';
import { zhCN } from './lib/locales/zh-CN';
import {
  LEGACY_ROUTE_REDIRECTS,
  resolveLegacyRoute,
  resolveSettingsPath,
  SETTINGS_SECTIONS,
} from './lib/workspace';

const expectedPrimaryPaths = ['/inbox', '/products', '/plans', '/specs', '/runs'];

const expectedPrimaryKeys: TranslationKey[] = [
  'nav.inbox',
  'nav.products',
  'nav.plans',
  'nav.specs',
  'nav.runs',
];

const expectedSettingsSections = [
  'general',
  'tokens',
  'repos',
  'integrations',
  'models',
  'templates',
  'capacity',
  'members',
  'auth',
] as const;

const newSettingsKeys: TranslationKey[] = [
  'settings.backToWorkspace',
  'settings.group.personal',
  'settings.group.integrations',
  'settings.group.engine',
  'settings.group.organization',
];

const breadcrumbPaths = [
  '/',
  '/inbox',
  '/issues',
  '/specs',
  '/runs',
  '/runs/run-1/g/1',
  '/settings/general',
  '/settings/tokens',
  '/settings/repos',
  '/settings/integrations',
  '/settings/models',
  '/settings/templates',
  '/settings/capacity',
  '/settings/members',
  '/settings/auth',
];

describe('craft delivery navigation contract', () => {
  it('keeps exactly four primary delivery destinations in canonical order', () => {
    expect(PRIMARY_NAV_ITEMS.map((item) => item.to)).toEqual(expectedPrimaryPaths);
    expect(PRIMARY_NAV_ITEMS.map((item) => item.translationKey)).toEqual(expectedPrimaryKeys);
    expect(PRIMARY_NAV_ITEMS.some((item) => item.to.startsWith('/settings'))).toBe(false);
  });

  it('defines all nine full-page settings sections and paths', () => {
    expect(SETTINGS_SECTIONS).toEqual(expectedSettingsSections);
    expect(SETTINGS_SECTIONS.map((section) => resolveSettingsPath(section))).toEqual(
      expectedSettingsSections.map((section) => `/settings/${section}`),
    );
    expect(resolveSettingsPath()).toBe('/settings/general');
    expect(resolveSettingsPath('appearance')).toBe('/settings/general');
    expect(resolveSettingsPath('defaults')).toBe('/settings/general');
  });

  it('recognizes canonical settings routes while normalizing trailing slashes', () => {
    expect(isSettingsRoute('/settings')).toBe(true);
    expect(isSettingsRoute('/settings/')).toBe(true);
    expect(isSettingsRoute('/settings/general')).toBe(true);
    expect(isSettingsRoute('/settings/auth/')).toBe(true);
    expect(isSettingsRoute('/')).toBe(false);
    expect(isSettingsRoute('/settings-old')).toBe(false);
    expect(isSettingsRoute('/runs/settings')).toBe(false);
  });

  it('groups all nine settings sections exactly once in semantic order', () => {
    expect(SETTINGS_NAV_GROUPS.map((group) => group.id)).toEqual([
      'personal',
      'integrations',
      'engine',
      'organization',
    ]);
    expect(SETTINGS_NAV_GROUPS.map((group) => group.translationKey)).toEqual([
      'settings.group.personal',
      'settings.group.integrations',
      'settings.group.engine',
      'settings.group.organization',
    ]);
    expect(SETTINGS_NAV_GROUPS.flatMap((group) => group.sections)).toEqual(
      expectedSettingsSections,
    );
    expect(
      new Set(SETTINGS_NAV_GROUPS.flatMap((group) => group.sections)).size,
    ).toBe(expectedSettingsSections.length);
  });

  it('preserves every legacy route as a seamless redirect', () => {
    expect(LEGACY_ROUTE_REDIRECTS).toEqual({
      '/': '/runs',
      '/fleet': '/runs',
      '/reviews': '/inbox',
      '/templates': '/settings/templates',
      '/capacity': '/settings/capacity',
    });

    for (const [legacyPath, targetPath] of Object.entries(LEGACY_ROUTE_REDIRECTS)) {
      expect(resolveLegacyRoute(legacyPath)).toBe(targetPath);
      expect(resolveLegacyRoute(`${legacyPath === '/' ? '' : legacyPath}/`)).toBe(targetPath);
    }
  });
});

describe('craft breadcrumb translation contract', () => {
  it('keeps settings breadcrumbs independent from the active repository', () => {
    for (const path of ['/settings', '/settings/general/', '/settings/auth']) {
      expect(getBreadcrumbPrefix(path, 'acme/delivery')).toEqual({
        kind: 'translation',
        key: 'settings.title',
      });
    }
    expect(getBreadcrumbPrefix('/runs', 'acme/delivery')).toEqual({
      kind: 'literal',
      text: 'acme/delivery',
    });
    expect(getBreadcrumbPrefix('/inbox', null)).toEqual({
      kind: 'translation',
      key: 'nav.console',
    });
  });

  it('maps every canonical and legacy route to an existing bilingual key', () => {
    for (const path of breadcrumbPaths) {
      const key = getBreadcrumbKey(path);
      expect(enUS[key].trim()).not.toBe('');
      expect(zhCN[key].trim()).not.toBe('');
    }
  });

  it('keeps navigation, settings, and breadcrumb labels in bilingual parity', () => {
    const settingsKeys = expectedSettingsSections.map(
      (section) => `settings.section.${section}` as TranslationKey,
    );
    const breadcrumbKeys = breadcrumbPaths.map((path) => getBreadcrumbKey(path));
    const requiredKeys = [
      ...expectedPrimaryKeys,
      ...newSettingsKeys,
      ...settingsKeys,
      ...breadcrumbKeys,
    ];

    for (const key of new Set(requiredKeys)) {
      expect(Object.prototype.hasOwnProperty.call(enUS, key)).toBe(true);
      expect(Object.prototype.hasOwnProperty.call(zhCN, key)).toBe(true);
      expect(enUS[key].trim()).not.toBe('');
      expect(zhCN[key].trim()).not.toBe('');
    }
  });

  it('provides non-empty bilingual labels for every settings focus-mode key', () => {
    for (const key of newSettingsKeys) {
      expect(Object.prototype.hasOwnProperty.call(enUS, key)).toBe(true);
      expect(Object.prototype.hasOwnProperty.call(zhCN, key)).toBe(true);
      expect(enUS[key].trim()).not.toBe('');
      expect(zhCN[key].trim()).not.toBe('');
    }
  });
});
