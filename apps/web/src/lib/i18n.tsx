import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from 'react';
import type { ReactNode } from 'react';
import { enUS, enUSEnums } from './locales/en-US';
import type { TranslationKey } from './locales/en-US';
import { zhCN, zhCNEnums } from './locales/zh-CN';

export type Locale = 'zh-CN' | 'en-US';
export type { TranslationKey };
export type EnumDomain = keyof typeof enUSEnums;

export const DEFAULT_LOCALE: Locale = 'en-US';
export const LOCALE_STORAGE_KEY = 'catalyst.locale';

export type TranslationParams = Record<string, string | number>;

export interface I18nContextValue {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  toggleLocale: () => void;
  t: (key: TranslationKey, params?: TranslationParams) => string;
  formatEnum: (domain: EnumDomain, value: string | null | undefined) => string;
  isZh: boolean;
}

export interface I18nProviderProps {
  children: ReactNode;
}

const messageCatalogs: Record<Locale, Record<TranslationKey, string>> = {
  'en-US': enUS,
  'zh-CN': zhCN,
};

const enumCatalogs = {
  'en-US': enUSEnums,
  'zh-CN': zhCNEnums,
} as const;

const I18nContext = createContext<I18nContextValue | null>(null);

function isLocale(value: string | null | undefined): value is Locale {
  return value === 'zh-CN' || value === 'en-US';
}

function getNavigatorLanguage(): string | null {
  if (typeof navigator === 'undefined') {
    return null;
  }

  return navigator.language ?? null;
}

function readStoredLocale(): string | null {
  try {
    if (typeof window === 'undefined') {
      return null;
    }

    return window.localStorage.getItem(LOCALE_STORAGE_KEY);
  } catch {
    return null;
  }
}

function persistLocale(locale: Locale): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
    }
  } catch {
    return;
  }
}

function syncDocumentLanguage(locale: Locale): void {
  try {
    if (typeof document !== 'undefined') {
      document.documentElement.lang = locale;
    }
  } catch {
    return;
  }
}

export function resolveInitialLocale(
  stored?: string | null,
  navigatorLanguage?: string | null,
): Locale {
  if (isLocale(stored)) {
    return stored;
  }

  if (/^zh/i.test(navigatorLanguage ?? '')) {
    return 'zh-CN';
  }

  return DEFAULT_LOCALE;
}

export function translateMessage(
  locale: Locale,
  key: TranslationKey,
  params?: TranslationParams,
): string {
  const message = messageCatalogs[locale][key] ?? enUS[key];

  return message.replace(/\{\{([A-Za-z0-9_]+)\}\}/g, (token, parameter: string) => {
    if (!params || !Object.prototype.hasOwnProperty.call(params, parameter)) {
      return token;
    }

    return String(params[parameter]);
  });
}

export function formatLocalizedEnum(
  locale: Locale,
  domain: EnumDomain,
  value: string | null | undefined,
): string {
  if (value === null || value === undefined) {
    return '';
  }

  const domainCatalog: Readonly<Record<string, string>> = enumCatalogs[locale][domain];
  return domainCatalog[value] ?? value;
}

export function I18nProvider({ children }: I18nProviderProps): React.ReactElement {
  const [locale, setLocaleState] = useState<Locale>(() =>
    resolveInitialLocale(readStoredLocale(), getNavigatorLanguage()),
  );

  useEffect(() => {
    syncDocumentLanguage(locale);
    persistLocale(locale);
  }, [locale]);

  const setLocale = useCallback((nextLocale: Locale) => {
    setLocaleState(nextLocale);
  }, []);

  const toggleLocale = useCallback(() => {
    setLocaleState((currentLocale) => (currentLocale === 'zh-CN' ? 'en-US' : 'zh-CN'));
  }, []);

  const t = useCallback(
    (key: TranslationKey, params?: TranslationParams) =>
      translateMessage(locale, key, params),
    [locale],
  );

  const formatEnum = useCallback(
    (domain: EnumDomain, value: string | null | undefined) =>
      formatLocalizedEnum(locale, domain, value),
    [locale],
  );

  const value: I18nContextValue = {
    locale,
    setLocale,
    toggleLocale,
    t,
    formatEnum,
    isZh: locale === 'zh-CN',
  };

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const context = useContext(I18nContext);

  if (!context) {
    throw new Error('useI18n must be used within I18nProvider');
  }

  return context;
}
