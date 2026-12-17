import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import {
  areNamespacesCached,
  createTranslator,
  preloadNamespaces,
  type I18nNamespace,
  type Translator,
} from './loader';
import {
  DEFAULT_LOCALE,
  getLocaleDir,
  isLocalePreference,
  LANG_STORAGE_KEY,
  resolveLocalePreference,
  type LocalePreference,
  type SupportedLocale,
  type TextDirection,
} from './locales';

export interface I18nContextValue extends Translator {
  preference: LocalePreference;
  ready: boolean;
  setPreference: (pref: LocalePreference) => void;
  setLocale: (locale: SupportedLocale) => void;
}

export function readStoredLocalePreference(storageKey = LANG_STORAGE_KEY): LocalePreference {
  if (typeof window === 'undefined') return 'auto';
  try {
    const val = window.localStorage.getItem(storageKey);
    return isLocalePreference(val) ? val : 'auto';
  } catch {
    return 'auto';
  }
}

export function applyLocaleToDocument(locale: SupportedLocale): TextDirection {
  const dir = getLocaleDir(locale);
  if (typeof document !== 'undefined') {
    document.documentElement.lang = locale;
    document.documentElement.dir = dir;
  }
  return dir;
}

/**
 * Applies any stored locale preference synchronously before first paint.
 */
export function initUiLocale(storageKey = LANG_STORAGE_KEY): SupportedLocale {
  const pref = readStoredLocalePreference(storageKey);
  const locale = resolveLocalePreference(pref);
  applyLocaleToDocument(locale);
  return locale;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export interface I18nProviderProps {
  children: React.ReactNode;
  namespaces: readonly I18nNamespace[];
  preference?: LocalePreference;
  forcedLocale?: SupportedLocale;
  storageKey?: string;
  applyToDocument?: boolean;
  onPreferenceChange?: (pref: LocalePreference) => void;
}

export function I18nProvider({
  children,
  namespaces,
  preference: controlledPreference,
  forcedLocale,
  storageKey = LANG_STORAGE_KEY,
  applyToDocument = true,
  onPreferenceChange,
}: I18nProviderProps): React.JSX.Element {
  const [uncontrolledPref, setUncontrolledPref] = useState<LocalePreference>(() =>
    readStoredLocalePreference(storageKey)
  );

  const preference: LocalePreference = forcedLocale
    ? forcedLocale
    : controlledPreference !== undefined
      ? controlledPreference
      : uncontrolledPref;

  const locale: SupportedLocale = forcedLocale ?? resolveLocalePreference(preference);
  const [loadVersion, setLoadVersion] = useState(0);

  const cachedNow = areNamespacesCached(locale, namespaces);

  useEffect(() => {
    if (applyToDocument) {
      applyLocaleToDocument(locale);
    }
  }, [applyToDocument, locale]);

  useEffect(() => {
    if (areNamespacesCached(locale, namespaces)) return;
    let cancelled = false;
    void preloadNamespaces(locale, namespaces).then(() => {
      if (!cancelled) {
        setLoadVersion((v) => v + 1);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [locale, namespaces]);

  useEffect(() => {
    if (typeof window === 'undefined' || forcedLocale || controlledPreference !== undefined) return;
    const handleStorage = (e: StorageEvent) => {
      if (e.key === storageKey || e.key === null) {
        setUncontrolledPref(readStoredLocalePreference(storageKey));
      }
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, [controlledPreference, forcedLocale, storageKey]);

  const setPreference = useCallback(
    (nextPref: LocalePreference) => {
      try {
        if (typeof window !== 'undefined') {
          window.localStorage.setItem(storageKey, nextPref);
        }
      } catch {
        // Ignore storage errors in restricted contexts
      }
      if (controlledPreference === undefined) {
        setUncontrolledPref(nextPref);
      }
      const nextLocale = resolveLocalePreference(nextPref);
      if (applyToDocument) {
        applyLocaleToDocument(nextLocale);
      }
      onPreferenceChange?.(nextPref);
    },
    [applyToDocument, controlledPreference, onPreferenceChange, storageKey]
  );

  const setLocale = useCallback(
    (nextLocale: SupportedLocale) => {
      setPreference(nextLocale);
    },
    [setPreference]
  );

  const value = useMemo<I18nContextValue>(() => {
    // Include loadVersion so translator re-reads freshly loaded non-English chunks
    void loadVersion;
    const translator = createTranslator(locale, namespaces);
    return {
      ...translator,
      preference,
      ready: cachedNow,
      setPreference,
      setLocale,
    };
  }, [cachedNow, loadVersion, locale, namespaces, preference, setLocale, setPreference]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

const FALLBACK_TRANSLATOR = createTranslator(DEFAULT_LOCALE, [
  'common',
  'popup',
  'dashboard',
  'guide',
  'content',
  'website',
]);

const FALLBACK_CONTEXT_VALUE: I18nContextValue = {
  ...FALLBACK_TRANSLATOR,
  preference: 'auto',
  ready: true,
  setPreference: () => undefined,
  setLocale: () => undefined,
};

export function useI18n(): I18nContextValue {
  return useContext(I18nContext) ?? FALLBACK_CONTEXT_VALUE;
}

export function useHasI18nProvider(): boolean {
  return useContext(I18nContext) !== null;
}
