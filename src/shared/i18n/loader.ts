import enCommon from './catalogs/en/common.json';
import enContent from './catalogs/en/content.json';
import enDashboard from './catalogs/en/dashboard.json';
import enGuide from './catalogs/en/guide.json';
import enPopup from './catalogs/en/popup.json';
import enWebsite from './catalogs/en/website.json';
import {
  formatDateTime as formatDateTimeRaw,
  formatNumber as formatNumberRaw,
  interpolate,
  type TranslateFn,
  type TranslationParams,
} from './interpolate';
import {
  DEFAULT_LOCALE,
  getLocaleDir,
  type SupportedLocale,
  type TextDirection,
} from './locales';

export type I18nNamespace =
  | 'common'
  | 'popup'
  | 'dashboard'
  | 'guide'
  | 'content'
  | 'website';

export type LocaleDictionary = Record<string, string>;

const EN_CATALOGS: Record<I18nNamespace, LocaleDictionary> = {
  common: enCommon,
  popup: enPopup,
  dashboard: enDashboard,
  guide: enGuide,
  content: enContent,
  website: enWebsite,
};

type JsonModuleLoader = () => Promise<{ default: LocaleDictionary }>;

const GLOB_LOADERS: Record<string, JsonModuleLoader> =
  typeof import.meta !== 'undefined' && typeof import.meta.glob === 'function'
    ? (import.meta.glob([
        './catalogs/*/{common,popup,dashboard,guide,content,website}.json',
        '!./catalogs/en/*.json',
      ]) as Record<string, JsonModuleLoader>)
    : {};

const loadedCache = new Map<string, LocaleDictionary>();
const inFlightCache = new Map<string, Promise<LocaleDictionary>>();

for (const ns of Object.keys(EN_CATALOGS) as I18nNamespace[]) {
  loadedCache.set(`${DEFAULT_LOCALE}:${ns}`, EN_CATALOGS[ns]);
}

function getCacheKey(locale: SupportedLocale, ns: I18nNamespace): string {
  return `${locale}:${ns}`;
}

export function getEnglishNamespace(ns: I18nNamespace): LocaleDictionary {
  return EN_CATALOGS[ns];
}

export function getCachedNamespace(
  locale: SupportedLocale,
  ns: I18nNamespace
): LocaleDictionary | null {
  return loadedCache.get(getCacheKey(locale, ns)) ?? null;
}

export async function loadNamespace(
  locale: SupportedLocale,
  ns: I18nNamespace
): Promise<LocaleDictionary> {
  const cacheKey = getCacheKey(locale, ns);
  const cached = loadedCache.get(cacheKey);
  if (cached) return cached;

  const existingPromise = inFlightCache.get(cacheKey);
  if (existingPromise) return existingPromise;

  const loaderKey = `./catalogs/${locale}/${ns}.json`;
  const loader = GLOB_LOADERS[loaderKey];
  if (!loader) {
    return EN_CATALOGS[ns];
  }

  const p = loader()
    .then((mod) => {
      const dict = mod?.default ?? {};
      loadedCache.set(cacheKey, dict);
      inFlightCache.delete(cacheKey);
      return dict;
    })
    .catch(() => {
      inFlightCache.delete(cacheKey);
      return EN_CATALOGS[ns];
    });

  inFlightCache.set(cacheKey, p);
  return p;
}

export async function preloadNamespaces(
  locale: SupportedLocale,
  namespaces: readonly I18nNamespace[]
): Promise<void> {
  if (locale === DEFAULT_LOCALE) return;
  await Promise.all(namespaces.map((ns) => loadNamespace(locale, ns)));
}

export function areNamespacesCached(
  locale: SupportedLocale,
  namespaces: readonly I18nNamespace[]
): boolean {
  if (locale === DEFAULT_LOCALE) return true;
  return namespaces.every((ns) => loadedCache.has(getCacheKey(locale, ns)));
}

export interface Translator {
  locale: SupportedLocale;
  dir: TextDirection;
  t: TranslateFn;
  formatNumber: (value: number, options?: Intl.NumberFormatOptions) => string;
  formatDateTime: (timestamp: number | Date, options?: Intl.DateTimeFormatOptions) => string;
}

export function createTranslator(
  locale: SupportedLocale,
  namespaces: readonly I18nNamespace[] = ['common']
): Translator {
  const dir = getLocaleDir(locale);
  const t: TranslateFn = (key: string, params?: TranslationParams): string => {
    let raw: string | undefined;
    if (locale !== DEFAULT_LOCALE) {
      for (const ns of namespaces) {
        const dict = loadedCache.get(getCacheKey(locale, ns));
        if (dict && typeof dict[key] === 'string') {
          raw = dict[key];
          break;
        }
      }
    }
    if (raw === undefined) {
      for (const ns of namespaces) {
        const dict = EN_CATALOGS[ns];
        if (typeof dict[key] === 'string') {
          raw = dict[key];
          break;
        }
      }
    }
    if (raw === undefined) {
      for (const ns of Object.keys(EN_CATALOGS) as I18nNamespace[]) {
        if (locale !== DEFAULT_LOCALE) {
          const dict = loadedCache.get(getCacheKey(locale, ns));
          if (dict && typeof dict[key] === 'string') {
            raw = dict[key];
            break;
          }
        }
        if (typeof EN_CATALOGS[ns][key] === 'string') {
          raw = EN_CATALOGS[ns][key];
          break;
        }
      }
    }
    if (raw === undefined) return key;
    return interpolate(raw, params);
  };

  return {
    locale,
    dir,
    t,
    formatNumber: (value, options) => formatNumberRaw(locale, value, options),
    formatDateTime: (timestamp, options) => formatDateTimeRaw(locale, timestamp, options),
  };
}

export const englishTranslator = createTranslator(DEFAULT_LOCALE, [
  'common',
  'popup',
  'dashboard',
  'guide',
  'content',
  'website',
]);
