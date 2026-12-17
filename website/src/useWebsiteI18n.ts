import { useI18n, useHasI18nProvider } from '../../src/shared/i18n/react';
import { englishTranslator } from '../../src/shared/i18n/loader';
import {
  DEFAULT_LOCALE,
  SITE_LANG_STORAGE_KEY,
  SupportedLocale,
  getLocaleDir,
} from '../../src/shared/i18n/locales';
import { formatNumber } from '../../src/shared/i18n/interpolate';

export function useWebsiteI18n() {
  const hasProvider = useHasI18nProvider();
  const ctx = useI18n();
  if (!hasProvider) {
    return {
      locale: DEFAULT_LOCALE as SupportedLocale,
      preference: DEFAULT_LOCALE as SupportedLocale,
      dir: getLocaleDir(DEFAULT_LOCALE),
      ready: true,
      t: englishTranslator.t,
      formatNumber: (v: number, opts?: Intl.NumberFormatOptions) =>
        formatNumber(DEFAULT_LOCALE, v, opts),
      formatDateTime: englishTranslator.formatDateTime,
      setPreference: () => {},
      setLocale: (_next: SupportedLocale) => {},
      switchSiteLocale: (next: SupportedLocale) => {
        try {
          window.localStorage.setItem(SITE_LANG_STORAGE_KEY, next);
        } catch {
          // ignore
        }
      },
    };
  }
  return {
    ...ctx,
    switchSiteLocale: (next: SupportedLocale) => {
      try {
        window.localStorage.setItem(SITE_LANG_STORAGE_KEY, next);
      } catch {
        // ignore
      }
      ctx.setPreference(next);
    },
  };
}
