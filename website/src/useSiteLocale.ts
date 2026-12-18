import {
  DEFAULT_LOCALE,
  SITE_LANG_STORAGE_KEY,
  SupportedLocale,
  detectBrowserLocale,
  normalizeSupportedLocale,
} from '../../src/shared/i18n/locales';

const SUGGEST_DISMISS_KEY = 'picalu_lang_suggest_dismissed';

export function getAssetBase(): string {
  if (typeof document === 'undefined') return '.';
  return document.documentElement.dataset.assetBase || '.';
}

export function getAssetSrc(relPath: string): string {
  const clean = relPath.replace(/^\.?\//, '');
  return `${getAssetBase()}/${clean}`;
}

export function detectInitialSiteLocale(forcedLocale?: SupportedLocale): SupportedLocale {
  const normalizedForced = normalizeSupportedLocale(forcedLocale);
  if (normalizedForced) {
    return normalizedForced;
  }
  if (typeof document !== 'undefined') {
    const normalizedDoc = normalizeSupportedLocale(document.documentElement.dataset.locale);
    if (normalizedDoc) {
      return normalizedDoc;
    }
  }
  if (typeof window !== 'undefined') {
    try {
      const seg = window.location.pathname.split('/').filter(Boolean)[0];
      const normalizedSeg = seg && seg !== 'en' ? normalizeSupportedLocale(seg) : null;
      if (normalizedSeg) {
        return normalizedSeg;
      }
      const queryLang = new URLSearchParams(window.location.search).get('lang');
      const normalizedQuery = normalizeSupportedLocale(queryLang);
      if (normalizedQuery) {
        return normalizedQuery;
      }
    } catch {
      // Ignore malformed location in constrained environments
    }
  }
  return DEFAULT_LOCALE;
}

export function getLocalizedHref(
  targetLocale: SupportedLocale,
  page: 'index' | 'privacy',
  hash?: string
): string {
  const inSubdir = getAssetBase() === '..';
  const rootPrefix = inSubdir ? '..' : '.';
  const filename = page === 'privacy' ? 'privacy.html' : '';
  const basePath =
    targetLocale === DEFAULT_LOCALE
      ? filename
        ? `${rootPrefix}/${filename}`
        : `${rootPrefix}/`
      : filename
        ? `${rootPrefix}/${targetLocale}/${filename}`
        : `${rootPrefix}/${targetLocale}/`;
  if (!hash) return basePath;
  const cleanHash = hash.replace(/^#/, '');
  return `${basePath}#${cleanHash}`;
}

export function getBrowserSuggestedLocale(currentLocale: SupportedLocale): SupportedLocale | null {
  try {
    if (typeof window === 'undefined') return null;
    if (window.localStorage.getItem(SITE_LANG_STORAGE_KEY)) return null;
    if (window.sessionStorage.getItem(SUGGEST_DISMISS_KEY) === '1') return null;
  } catch {
    return null;
  }
  const detected = detectBrowserLocale();
  if (!detected || detected === currentLocale) return null;
  return detected;
}

export function dismissLocaleSuggestion(): void {
  try {
    window.sessionStorage.setItem(SUGGEST_DISMISS_KEY, '1');
  } catch {
    // Ignore storage restriction
  }
}

export function persistAndNavigateSiteLocale(
  nextLocale: SupportedLocale,
  page: 'index' | 'privacy',
  setLocaleState: (locale: SupportedLocale) => void
): void {
  try {
    window.localStorage.setItem(SITE_LANG_STORAGE_KEY, nextLocale);
  } catch {
    // Ignore storage restriction
  }
  setLocaleState(nextLocale);

  if (
    typeof document !== 'undefined' &&
    document.documentElement.dataset.multiLocale === '1' &&
    typeof window !== 'undefined'
  ) {
    const hash = page === 'index' ? window.location.hash.replace(/^#/, '') : undefined;
    window.location.assign(getLocalizedHref(nextLocale, page, hash));
  }
}
