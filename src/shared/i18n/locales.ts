export type TextDirection = 'ltr' | 'rtl';

export interface LocaleMeta {
  code: string;
  chromeLocale: string;
  shortLabel: string;
  nativeLabel: string;
  englishName: string;
  dir: TextDirection;
  ogLocale: string;
}

export const SUPPORTED_LOCALES = [
  { code: 'en', chromeLocale: 'en', shortLabel: 'EN', nativeLabel: 'English', englishName: 'English', dir: 'ltr', ogLocale: 'en_US' },
  { code: 'es', chromeLocale: 'es', shortLabel: 'ES', nativeLabel: 'Español', englishName: 'Spanish', dir: 'ltr', ogLocale: 'es_ES' },
  { code: 'pt-BR', chromeLocale: 'pt_BR', shortLabel: 'PT-BR', nativeLabel: 'Português (Brasil)', englishName: 'Portuguese (Brazil)', dir: 'ltr', ogLocale: 'pt_BR' },
  { code: 'pt-PT', chromeLocale: 'pt_PT', shortLabel: 'PT-PT', nativeLabel: 'Português (Portugal)', englishName: 'Portuguese (Portugal)', dir: 'ltr', ogLocale: 'pt_PT' },
  { code: 'fr', chromeLocale: 'fr', shortLabel: 'FR', nativeLabel: 'Français', englishName: 'French', dir: 'ltr', ogLocale: 'fr_FR' },
  { code: 'de', chromeLocale: 'de', shortLabel: 'DE', nativeLabel: 'Deutsch', englishName: 'German', dir: 'ltr', ogLocale: 'de_DE' },
  { code: 'it', chromeLocale: 'it', shortLabel: 'IT', nativeLabel: 'Italiano', englishName: 'Italian', dir: 'ltr', ogLocale: 'it_IT' },
  { code: 'nl', chromeLocale: 'nl', shortLabel: 'NL', nativeLabel: 'Nederlands', englishName: 'Dutch', dir: 'ltr', ogLocale: 'nl_NL' },
  { code: 'pl', chromeLocale: 'pl', shortLabel: 'PL', nativeLabel: 'Polski', englishName: 'Polish', dir: 'ltr', ogLocale: 'pl_PL' },
  { code: 'tr', chromeLocale: 'tr', shortLabel: 'TR', nativeLabel: 'Türkçe', englishName: 'Turkish', dir: 'ltr', ogLocale: 'tr_TR' },
  { code: 'ru', chromeLocale: 'ru', shortLabel: 'RU', nativeLabel: 'Русский', englishName: 'Russian', dir: 'ltr', ogLocale: 'ru_RU' },
  { code: 'uk', chromeLocale: 'uk', shortLabel: 'UK', nativeLabel: 'Українська', englishName: 'Ukrainian', dir: 'ltr', ogLocale: 'uk_UA' },
  { code: 'ja', chromeLocale: 'ja', shortLabel: 'JA', nativeLabel: '日本語', englishName: 'Japanese', dir: 'ltr', ogLocale: 'ja_JP' },
  { code: 'ko', chromeLocale: 'ko', shortLabel: 'KO', nativeLabel: '한국어', englishName: 'Korean', dir: 'ltr', ogLocale: 'ko_KR' },
  { code: 'zh-CN', chromeLocale: 'zh_CN', shortLabel: 'ZH-CN', nativeLabel: '简体中文', englishName: 'Chinese (Simplified)', dir: 'ltr', ogLocale: 'zh_CN' },
  { code: 'zh-TW', chromeLocale: 'zh_TW', shortLabel: 'ZH-TW', nativeLabel: '繁體中文', englishName: 'Chinese (Traditional)', dir: 'ltr', ogLocale: 'zh_TW' },
  { code: 'vi', chromeLocale: 'vi', shortLabel: 'VI', nativeLabel: 'Tiếng Việt', englishName: 'Vietnamese', dir: 'ltr', ogLocale: 'vi_VN' },
  { code: 'id', chromeLocale: 'id', shortLabel: 'ID', nativeLabel: 'Bahasa Indonesia', englishName: 'Indonesian', dir: 'ltr', ogLocale: 'id_ID' },
  { code: 'hi', chromeLocale: 'hi', shortLabel: 'HI', nativeLabel: 'हिन्दी', englishName: 'Hindi', dir: 'ltr', ogLocale: 'hi_IN' },
  { code: 'ar', chromeLocale: 'ar', shortLabel: 'AR', nativeLabel: 'العربية', englishName: 'Arabic', dir: 'rtl', ogLocale: 'ar_AR' },
  { code: 'he', chromeLocale: 'he', shortLabel: 'HE', nativeLabel: 'עברית', englishName: 'Hebrew', dir: 'rtl', ogLocale: 'he_IL' },
] as const satisfies readonly LocaleMeta[];

export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number]['code'];
export type LocalePreference = 'auto' | SupportedLocale;

export const DEFAULT_LOCALE: SupportedLocale = 'en';
export const LANG_STORAGE_KEY = 'ytai_ui_lang';
export const SITE_LANG_STORAGE_KEY = 'picalu_site_lang';

const LOCALE_BY_CODE = new Map<string, (typeof SUPPORTED_LOCALES)[number]>(
  SUPPORTED_LOCALES.map((m) => [m.code.toLowerCase(), m])
);

const PRIMARY_SUBTAG_MAP: Record<string, SupportedLocale> = {
  en: 'en',
  es: 'es',
  pt: 'pt-BR',
  fr: 'fr',
  de: 'de',
  it: 'it',
  nl: 'nl',
  pl: 'pl',
  tr: 'tr',
  ru: 'ru',
  uk: 'uk',
  ja: 'ja',
  ko: 'ko',
  zh: 'zh-CN',
  vi: 'vi',
  id: 'id',
  in: 'id',
  hi: 'hi',
  ar: 'ar',
  he: 'he',
  iw: 'he',
};

export function normalizeSupportedLocale(value: unknown): SupportedLocale | null {
  if (typeof value !== 'string') return null;
  return LOCALE_BY_CODE.get(value.trim().toLowerCase())?.code ?? null;
}

export function isSupportedLocale(value: unknown): value is SupportedLocale {
  return normalizeSupportedLocale(value) !== null;
}

export function isLocalePreference(value: unknown): value is LocalePreference {
  return value === 'auto' || isSupportedLocale(value);
}

export function getLocaleMeta(locale: SupportedLocale): (typeof SUPPORTED_LOCALES)[number] {
  return LOCALE_BY_CODE.get(locale.toLowerCase()) ?? SUPPORTED_LOCALES[0];
}

export function getLocaleDir(locale: SupportedLocale): TextDirection {
  return getLocaleMeta(locale).dir;
}

function matchSingleCandidate(rawCandidate: string | null | undefined): SupportedLocale | null {
  if (typeof rawCandidate !== 'string') return null;
  const normalized = rawCandidate.trim().replace(/_/g, '-').toLowerCase();
  if (!normalized) return null;

  const exact = LOCALE_BY_CODE.get(normalized);
  if (exact) return exact.code;

  if (
    normalized === 'zh' ||
    normalized.startsWith('zh-hans') ||
    normalized === 'zh-sg' ||
    normalized === 'zh-my'
  ) {
    return 'zh-CN';
  }
  if (
    normalized.startsWith('zh-hant') ||
    normalized === 'zh-hk' ||
    normalized === 'zh-mo' ||
    normalized === 'zh-tw'
  ) {
    return 'zh-TW';
  }

  if (normalized === 'iw' || normalized.startsWith('iw-')) return 'he';
  if (normalized === 'in' || normalized.startsWith('in-')) return 'id';

  const primary = normalized.split('-')[0];
  if (primary && PRIMARY_SUBTAG_MAP[primary]) {
    return PRIMARY_SUBTAG_MAP[primary];
  }

  return null;
}

export function resolveLocale(
  candidates: readonly (string | null | undefined)[]
): SupportedLocale {
  for (const candidate of candidates) {
    const matched = matchSingleCandidate(candidate);
    if (matched) return matched;
  }
  return DEFAULT_LOCALE;
}

export function detectBrowserLocale(): SupportedLocale {
  const candidates: (string | null | undefined)[] = [];
  try {
    if (typeof chrome !== 'undefined' && typeof chrome.i18n?.getUILanguage === 'function') {
      candidates.push(chrome.i18n.getUILanguage());
    }
  } catch {
    // Ignore chrome.i18n access issues outside extension context
  }
  if (typeof navigator !== 'undefined') {
    if (Array.isArray(navigator.languages)) {
      candidates.push(...navigator.languages);
    }
    candidates.push(navigator.language);
  }
  return resolveLocale(candidates);
}

export function resolveLocalePreference(pref: LocalePreference | string | undefined): SupportedLocale {
  if (pref && pref !== 'auto') {
    const normalized = normalizeSupportedLocale(pref);
    if (normalized) return normalized;
  }
  return detectBrowserLocale();
}
