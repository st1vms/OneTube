import enCommon from './catalogs/en/common.json';
import enContent from './catalogs/en/content.json';
import {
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

export type ContentLocaleBundle = Record<string, string>;

const EN_CONTENT_BUNDLE: ContentLocaleBundle = {
  ...enCommon,
  ...enContent,
};

let activeLocale: SupportedLocale = DEFAULT_LOCALE;
let activeBundle: ContentLocaleBundle = EN_CONTENT_BUNDLE;

export function getContentLocale(): SupportedLocale {
  return activeLocale;
}

export function getContentDir(): TextDirection {
  return getLocaleDir(activeLocale);
}

export function setContentLocaleBundle(
  locale: SupportedLocale,
  bundle?: ContentLocaleBundle | null
): void {
  activeLocale = locale;
  activeBundle =
    locale === DEFAULT_LOCALE || !bundle
      ? EN_CONTENT_BUNDLE
      : { ...EN_CONTENT_BUNDLE, ...bundle };
}

export function resetContentLocale(): void {
  activeLocale = DEFAULT_LOCALE;
  activeBundle = EN_CONTENT_BUNDLE;
}

export const tc: TranslateFn = (key: string, params?: TranslationParams): string => {
  const raw = activeBundle[key] ?? EN_CONTENT_BUNDLE[key];
  if (typeof raw !== 'string') return key;
  return interpolate(raw, params);
};

export function applyContentDir(el: HTMLElement): void {
  el.dir = getContentDir();
  el.lang = activeLocale;
}
